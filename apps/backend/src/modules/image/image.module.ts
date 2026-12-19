import { Module } from '@nestjs/common';
import { ImageService } from './image.service';
import { ImageController } from './image.controller';
import { ImageProjectService } from './image-project.service';
import { PrismaModule } from '../../prisma/prisma.module';
import { ObjectStorageModule } from '../../object-storage/object-storage.module';
import { WalletModule } from '../wallet/wallet.module';
import { ProvidersModule } from '../providers/providers.module';
import { AdaptersModule } from '../chat/adapters/adapters.module';
import { RedisModule } from '../../redis/redis.module';
import { ImageQueueService } from './image-queue.service';
import { SettingsModule } from '../settings/settings.module';

@Module({
  imports: [
    PrismaModule,
    ObjectStorageModule,
    WalletModule,
    ProvidersModule,
    AdaptersModule,
    RedisModule,
    SettingsModule,
  ],
  controllers: [ImageController],
  providers: [ImageService, ImageQueueService, ImageProjectService],
  exports: [ImageService],
})
export class ImageModule {}
