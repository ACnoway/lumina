import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsNumber,
  IsObject,
  IsString,
  Length,
  Matches,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

export const MAX_CANVAS_NODES = 500;

export class ImageProjectNameDto {
  @ApiProperty({ minLength: 1, maxLength: 60 })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(1, 60, { message: '项目名称需为 1–60 个字符' })
  @Matches(/^\P{Cc}+$/u, { message: '项目名称不能包含控制字符' })
  name!: string;
}

export class AssignImageProjectDto {
  @ApiProperty()
  @Matches(/^[a-zA-Z0-9_-]{1,64}$/)
  projectId!: string;
}

class PositionDto {
  @ApiProperty()
  @IsNumber()
  @Min(-1_000_000)
  @Max(1_000_000)
  x!: number;

  @ApiProperty()
  @IsNumber()
  @Min(-1_000_000)
  @Max(1_000_000)
  y!: number;
}

class CanvasNodeDto extends PositionDto {
  @ApiProperty()
  @Matches(/^[a-zA-Z0-9_-]{1,64}$/)
  taskId!: string;

  @ApiProperty()
  @IsInt()
  @Min(0)
  @Max(3)
  sequence!: number;

  @ApiProperty()
  @IsNumber()
  @Min(64)
  @Max(2048)
  width!: number;
}

class CanvasViewportDto extends PositionDto {
  @ApiProperty()
  @IsNumber()
  @Min(0.1)
  @Max(4)
  zoom!: number;
}

export class ImageProjectLayoutDto {
  @ApiProperty()
  @IsInt()
  @Min(0)
  @Max(2_147_483_646)
  revision!: number;

  @ApiProperty({ type: [CanvasNodeDto], maxItems: MAX_CANVAS_NODES })
  @IsArray()
  @ArrayMaxSize(MAX_CANVAS_NODES)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => CanvasNodeDto)
  nodes!: CanvasNodeDto[];

  @ApiProperty({ type: CanvasViewportDto, nullable: true })
  @ValidateIf((_dto, value) => value !== null)
  @IsObject()
  @ValidateNested()
  @Type(() => CanvasViewportDto)
  viewport!: CanvasViewportDto | null;
}
