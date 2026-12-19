import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ObjectStorageService } from '../../object-storage/object-storage.service';
import { PrismaService } from '../../prisma/prisma.service';
import { createWithinUserQuota, MAX_IMAGE_PROJECTS_PER_USER } from '../resource-quota';
import { ImageProjectLayoutDto, MAX_CANVAS_NODES } from './dto/image-project.dto';

const summarySelect = {
  id: true,
  name: true,
  revision: true,
  _count: { select: { tasks: true } },
} as const;

function summary({
  id,
  name,
  revision,
  _count,
}: Prisma.ImageProjectGetPayload<{ select: typeof summarySelect }>) {
  return { id, name, revision, taskCount: _count.tasks };
}

type Artwork = {
  taskId: string;
  sequence: number;
  imageKey: string | null;
  imageUrl: string | null;
  prompt: string;
  width: number | null;
  height: number | null;
};

export async function requireImageProject(
  prisma: Prisma.TransactionClient,
  userId: string,
  id: string,
) {
  const project = await prisma.imageProject.findUnique({
    where: { id, userId },
    select: { revision: true },
  });
  if (!project) throw new NotFoundException('生图项目不存在');
  return project;
}

@Injectable()
export class ImageProjectService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: ObjectStorageService,
  ) {}

  async list(userId: string) {
    const projects = await this.prisma.imageProject.findMany({
      where: { userId },
      select: summarySelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return projects.map(summary);
  }

  async create(userId: string, name: string) {
    const project = await createWithinUserQuota(
      this.prisma,
      userId,
      'image-projects',
      MAX_IMAGE_PROJECTS_PER_USER,
      (tx) => tx.imageProject.count({ where: { userId } }),
      (tx) => tx.imageProject.create({ data: { userId, name }, select: summarySelect }),
    );
    return summary(project);
  }

  async rename(userId: string, id: string, name: string) {
    try {
      return summary(
        await this.prisma.imageProject.update({
          where: { id, userId },
          data: { name },
          select: summarySelect,
        }),
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw new NotFoundException('生图项目不存在');
      }
      throw error;
    }
  }

  async remove(userId: string, id: string) {
    // ON DELETE SET NULL detaches tasks atomically without touching lease timestamps.
    const result = await this.prisma.imageProject.deleteMany({ where: { id, userId } });
    if (!result.count) throw new NotFoundException('生图项目不存在');
    return { ok: true };
  }

  async assign(userId: string, taskId: string, projectId: string) {
    return this.prisma.$transaction(async (tx) => {
      // Hold the target until commit; avoid Prisma's @updatedAt on the worker heartbeat.
      const target = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "image_projects" WHERE "id" = ${projectId} AND "userId" = ${userId} FOR KEY SHARE`;
      if (!target.length) throw new NotFoundException('生图项目不存在');
      const count = await tx.$executeRaw`
        UPDATE "image_generations" SET "projectId" = ${projectId}
        WHERE "id" = ${taskId} AND "userId" = ${userId} AND "projectId" IS NULL`;
      if (!count) {
        const own = await tx.imageGeneration.findUnique({
          where: { id: taskId, userId },
          select: { id: true },
        });
        if (!own) throw new NotFoundException('生图任务不存在');
        throw new ConflictException('该任务已归入项目，请刷新后重试');
      }
      return { ok: true };
    });
  }

  async getLayout(userId: string, id: string): Promise<ImageProjectLayoutDto> {
    const project = await this.prisma.imageProject.findUnique({
      where: { id, userId },
      select: { revision: true, layout: true },
    });
    if (!project) throw new NotFoundException('生图项目不存在');
    const { nodes, viewport } = project.layout as unknown as Omit<
      ImageProjectLayoutDto,
      'revision'
    >;
    return { revision: project.revision, nodes, viewport };
  }

  async saveLayout(
    userId: string,
    id: string,
    { revision, nodes, viewport }: ImageProjectLayoutDto,
  ) {
    const project = await requireImageProject(this.prisma, userId, id);
    const conflict = '画布已更新，请重新加载后再保存';
    if (project.revision !== revision) throw new ConflictException(conflict);

    // A task can enter this project but can never leave it while the project exists.
    // Validate one batch; the conditional write below fences concurrent saves/deletes.
    if (nodes.length) {
      const taskIds = [...new Set(nodes.map((node) => node.taskId))];
      const tasks = await this.prisma.imageGeneration.findMany({
        where: { userId, projectId: id, id: { in: taskIds } },
        select: {
          id: true,
          status: true,
          imageKey: true,
          imageUrl: true,
          images: { select: { sequence: true, status: true, imageKey: true, imageUrl: true } },
        },
      });
      const valid = new Set<string>();
      for (const task of tasks) {
        const images = task.images.length ? task.images : [{ ...task, sequence: 0 }];
        for (const image of images) {
          if (image.status === 'SUCCESS' && (image.imageKey || image.imageUrl)) {
            valid.add(`${task.id}:${image.sequence}`);
          }
        }
      }
      for (const node of nodes) {
        if (!valid.delete(`${node.taskId}:${node.sequence}`)) {
          throw new BadRequestException('画布仅允许本项目中已成功生成的图片，且不能重复');
        }
      }
    }

    const layout = {
      nodes: nodes.map(({ taskId, sequence, x, y, width }) => ({ taskId, sequence, x, y, width })),
      viewport: viewport && { x: viewport.x, y: viewport.y, zoom: viewport.zoom },
    };
    const result = await this.prisma.imageProject.updateMany({
      where: { id, userId, revision },
      data: { layout, revision: { increment: 1 } },
    });
    if (!result.count) throw new ConflictException(conflict);
    return { revision: revision + 1 };
  }

  async artworks(userId: string, id: string) {
    await requireImageProject(this.prisma, userId, id);
    // Only fall back to the parent for pre-multi-image records, never for a failed child.
    const rows = await this.prisma.$queryRaw<Artwork[]>`
      SELECT t."id" AS "taskId", COALESCE(i."sequence", 0) AS "sequence", LEFT(t."prompt", 120) AS "prompt",
             CASE WHEN i."id" IS NULL THEN t."imageKey" ELSE i."imageKey" END AS "imageKey",
             CASE WHEN i."id" IS NULL THEN t."imageUrl" ELSE i."imageUrl" END AS "imageUrl",
             CASE WHEN i."id" IS NULL THEN t."width" ELSE i."width" END AS "width",
             CASE WHEN i."id" IS NULL THEN t."height" ELSE i."height" END AS "height"
      FROM "image_generations" t LEFT JOIN "image_generation_images" i ON i."generationId" = t."id"
      WHERE t."userId" = ${userId} AND t."projectId" = ${id} AND (
        (i."status" = 'SUCCESS' AND COALESCE(NULLIF(i."imageKey", ''), NULLIF(i."imageUrl", '')) IS NOT NULL)
        OR (i."id" IS NULL AND t."status" = 'SUCCESS' AND COALESCE(NULLIF(t."imageKey", ''), NULLIF(t."imageUrl", '')) IS NOT NULL)
      )
      ORDER BY t."createdAt" DESC, t."id" DESC, i."sequence" ASC LIMIT ${MAX_CANVAS_NODES + 1}`;
    const items = [];
    const batchSize = 8;
    const limit = Math.min(rows.length, MAX_CANVAS_NODES);
    for (let start = 0; start < limit; start += batchSize) {
      const batch = rows.slice(start, Math.min(start + batchSize, limit));
      items.push(
        ...(await Promise.all(
          batch.map(async ({ imageKey, imageUrl, ...artwork }) => ({
            ...artwork,
            src: imageKey ? await this.storage.getPresignedUrl(imageKey) : imageUrl!,
          })),
        )),
      );
    }
    return { items, truncated: rows.length > MAX_CANVAS_NODES };
  }
}
