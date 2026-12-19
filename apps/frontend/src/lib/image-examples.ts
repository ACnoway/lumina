import type { CreateImageTaskDto } from '@lumina/shared';

export const imageExamples = [
  {
    id: 'coast', title: '海岸灯塔', ratio: '4:3',
    prompt: '复古旅行海报，夏日午后的海岸，一座白色红顶灯塔矗立在右侧赭红色的悬崖上。深蓝海面上有一艘白帆船，近处松枝探入画面，远处海鸥掠过奶油色的云。大块平涂色彩，丝网印刷颗粒，不加文字。',
  },
  {
    id: 'lake', title: '暮色山湖', ratio: '16:9',
    prompt: '傍晚的高山湖泊，橘粉色的夕阳落在两座雪山之间。湖面倒映着金色的光，岸边深紫色的针叶林层层叠叠，前景有一间亮着灯的小木屋。横幅构图，剪纸插画，柔和的纸张纹理。',
  },
  {
    id: 'lemon', title: '柠檬静物', ratio: '1:1',
    prompt: '地中海风格静物画，蓝白条纹陶罐里插着一枝挂满黄柠檬的绿枝，桌上摆着一颗切开的柠檬。浅杏色墙壁，窗外的阳光斜斜洒在粉橘色桌布上，清晰的蓝紫色投影，简练的几何形状，水粉画质感。',
  },
] as const satisfies readonly { id: string; title: string; ratio: NonNullable<CreateImageTaskDto['aspectRatio']>; prompt: string }[];

export function findImageExample(id: string | null) {
  return imageExamples.find((example) => example.id === id);
}
