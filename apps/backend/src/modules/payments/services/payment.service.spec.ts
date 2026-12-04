import 'reflect-metadata';
import { PaymentChannel, PaymentOrder, PaymentOrderStatus } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../prisma/prisma.service';
import { RedisService } from '../../../redis/redis.service';
import { WalletService } from '../../wallet/wallet.service';
import { SettingsService } from '../../settings/settings.service';
import { PaymentChannelError, PaymentErrorCode } from '../core/payment.errors';
import { PaymentService } from './payment.service';

function makeOrder(status: PaymentOrderStatus = PaymentOrderStatus.PENDING): PaymentOrder & { channel: PaymentChannel } {
  const channel = {
    id: 'channel-1',
    name: '测试易支付',
    type: 'EPAY',
  } as PaymentChannel;
  return {
    id: 'payment-order-1',
    orderNo: 'LM202609190000001234',
    userId: 'user-1',
    channelId: channel.id,
    channelConfigVersion: 1,
    channelType: channel.type,
    paymentMethod: 'ALIPAY',
    scene: 'QR',
    amount: new Decimal('10.00'),
    currency: 'CNY',
    photonAmount: new Decimal('100'),
    photonPerCny: new Decimal('10'),
    subject: '测试充值',
    status,
    providerTradeNo: null,
    paidAmount: null,
    payerAmount: null,
    paidAt: null,
    expireAt: new Date(Date.now() + 30 * 60 * 1000),
    clientIp: null,
    idempotencyKey: 'payment-idempotency-1',
    metadata: null,
    failureCode: null,
    failureMessage: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    channel,
  };
}

function createService() {
  const prisma = {
    paymentOrder: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    paymentCallbackEvent: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    $executeRaw: jest.fn().mockResolvedValue(1),
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(async (callback) => callback(prisma));
  const walletService = { recharge: jest.fn() };
  const adapter = {
    createPayment: jest.fn(),
    queryPayment: jest.fn(),
    parseNotification: jest.fn(),
    buildNotificationResponse: jest.fn((success: boolean) => ({ body: success ? 'success' : 'fail' })),
  };
  const channel = makeOrder().channel;
  const channels = {
    getById: jest.fn().mockResolvedValue({ adapter, config: {} }),
    getUsableChannel: jest.fn().mockResolvedValue({ channel, adapter, config: {} }),
    getUsableChannelForMethod: jest.fn().mockResolvedValue({ channel, adapter, config: {} }),
    getNotificationCandidates: jest.fn().mockResolvedValue([{ channel, adapter, version: 1, config: {} }]),
  };
  const settingsService = {
    getCurrencySettings: jest.fn().mockResolvedValue({ photonPerCny: 10 }),
  };
  const config = {
    get: jest.fn((key: string) => key === 'PAYMENT_NOTIFY_BASE_URL' ? 'https://api.example.com' : undefined),
  };
  const redis = {
    isRateLimited: jest.fn().mockResolvedValue(false),
    setNX: jest.fn().mockResolvedValue(true),
    releaseLock: jest.fn().mockResolvedValue(true),
  };
  const service = new PaymentService(
    prisma as unknown as PrismaService,
    walletService as unknown as WalletService,
    settingsService as unknown as SettingsService,
    channels as never,
    config as unknown as ConfigService,
    redis as unknown as RedisService,
  );
  return { service, prisma, walletService, adapter, channels, settingsService, config, redis };
}

describe('PaymentService', () => {
  it('limits new orders without blocking idempotent retrieval', async () => {
    const { service, prisma, redis, channels } = createService();
    const order = makeOrder();
    prisma.paymentOrder.findFirst.mockResolvedValueOnce(order).mockResolvedValueOnce(null);
    redis.isRateLimited.mockResolvedValue(true);
    await expect(service.createPayment({ id: order.userId } as never, { amount: '10', paymentMethod: 'ALIPAY' }, 'existing'))
      .resolves.toMatchObject({ orderNo: order.orderNo });
    expect(redis.isRateLimited).not.toHaveBeenCalled();
    await expect(service.createPayment({ id: order.userId } as never, { amount: '10', paymentMethod: 'ALIPAY' }, 'new'))
      .rejects.toThrow('创建支付订单过于频繁');
    expect(channels.getUsableChannelForMethod).not.toHaveBeenCalled();
  });

  it('reuses the persisted order when another recent sync holds the order quota', async () => {
    const { service, prisma, adapter, redis } = createService();
    const order = makeOrder();
    prisma.paymentOrder.findFirst.mockResolvedValue(order);
    redis.setNX.mockResolvedValue(false);
    await expect(service.syncOrder(order.userId, order.orderNo)).resolves.toMatchObject({ status: 'PENDING' });
    expect(redis.setNX).toHaveBeenCalledWith(`payment:sync:order:${order.id}`, expect.any(String), 10);
    expect(adapter.queryPayment).not.toHaveBeenCalled();
  });

  it('blocks repeated syncs before reaching the payment provider', async () => {
    const { service, prisma, adapter, redis } = createService();
    const order = makeOrder();
    prisma.paymentOrder.findFirst.mockResolvedValue(order);
    redis.isRateLimited.mockResolvedValue(true);
    await expect(service.syncOrder(order.userId, order.orderNo)).rejects.toThrow('同步支付订单过于频繁');
    expect(adapter.queryPayment).not.toHaveBeenCalled();
  });

  it('enforces the pending order quota before creating an order', async () => {
    const { service, prisma, adapter } = createService();
    prisma.paymentOrder.findFirst.mockResolvedValue(null);
    prisma.paymentOrder.count.mockResolvedValue(5);
    await expect(service.createPayment({ id: 'user-1' } as never, { amount: '10', paymentMethod: 'ALIPAY' }, 'new'))
      .rejects.toThrow('待支付订单已达上限');
    expect(prisma.paymentOrder.create).not.toHaveBeenCalled();
    expect(adapter.createPayment).not.toHaveBeenCalled();
  });

  it('enforces the shared channel quota before creating an order', async () => {
    const { service, prisma, redis, adapter } = createService();
    prisma.paymentOrder.findFirst.mockResolvedValue(null);
    redis.isRateLimited.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await expect(service.createPayment({ id: 'user-1' } as never, { amount: '10', paymentMethod: 'ALIPAY' }, 'new'))
      .rejects.toThrow('支付渠道请求过于频繁');
    expect(redis.isRateLimited).toHaveBeenNthCalledWith(2, 'payment:channel:create:channel-1', 60, 60);
    expect(prisma.paymentOrder.create).not.toHaveBeenCalled();
    expect(adapter.createPayment).not.toHaveBeenCalled();
  });

  it('enforces the shared channel sync quota and releases the per-order cooldown', async () => {
    const { service, prisma, redis, adapter } = createService();
    const order = makeOrder();
    prisma.paymentOrder.findFirst.mockResolvedValue(order);
    redis.isRateLimited.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await expect(service.syncOrder(order.userId, order.orderNo)).rejects.toThrow('支付渠道查询过于频繁');
    expect(redis.isRateLimited).toHaveBeenNthCalledWith(2, 'payment:channel:sync:channel-1', 120, 60);
    expect(redis.releaseLock).toHaveBeenCalledWith(`payment:sync:order:${order.id}`, redis.setNX.mock.calls[0][1]);
    expect(adapter.queryPayment).not.toHaveBeenCalled();
  });

  it('limits regenerated payment actions before reaching the provider', async () => {
    const { service, prisma, adapter, redis } = createService();
    const order = { ...makeOrder(), metadata: null };
    prisma.paymentOrder.findFirst.mockResolvedValue(order);
    redis.isRateLimited.mockResolvedValue(true);
    await expect(service.resumePayment(order.userId, order.orderNo)).rejects.toThrow('恢复支付过于频繁');
    expect(adapter.createPayment).not.toHaveBeenCalled();
  });

  it('applies the same shared channel quota when regenerating an action', async () => {
    const { service, prisma, adapter, redis } = createService();
    const order = { ...makeOrder(), metadata: null };
    prisma.paymentOrder.findFirst.mockResolvedValue(order);
    redis.isRateLimited.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await expect(service.resumePayment(order.userId, order.orderNo)).rejects.toThrow('支付渠道请求过于频繁');
    expect(redis.isRateLimited).toHaveBeenNthCalledWith(2, 'payment:channel:create:channel-1', 60, 60);
    expect(adapter.createPayment).not.toHaveBeenCalled();
  });

  it('recovers claimed payments without checking the sync quota', async () => {
    const { service, prisma, walletService, redis } = createService();
    const order = { ...makeOrder(), paidAt: new Date(), paidAmount: new Decimal('10') };
    prisma.paymentOrder.findFirst.mockResolvedValue(order);
    prisma.paymentOrder.updateMany.mockResolvedValue({ count: 1 });
    walletService.recharge.mockResolvedValue({});
    redis.isRateLimited.mockResolvedValue(true);
    await service.syncOrder(order.userId, order.orderNo);
    expect(walletService.recharge).toHaveBeenCalled();
    expect(redis.isRateLimited).not.toHaveBeenCalled();
  });
  it('does not credit the wallet for an unpaid query result', async () => {
    const { service, prisma, walletService, adapter } = createService();
    const order = makeOrder();
    prisma.paymentOrder.findFirst
      .mockResolvedValueOnce(order)
      .mockResolvedValueOnce(order);
    adapter.queryPayment.mockResolvedValue({
      status: 'PENDING',
      providerTradeNo: 'T-unpaid',
      amount: '10.00',
      currency: 'CNY',
    });

    await expect(service.syncOrder(order.userId, order.orderNo)).resolves.toMatchObject({ status: 'PENDING' });
    expect(walletService.recharge).not.toHaveBeenCalled();
    expect(prisma.paymentOrder.updateMany).not.toHaveBeenCalled();
  });

  it('rejects recharge amounts below 0.1 yuan before selecting a channel', async () => {
    const { service, prisma } = createService();
    prisma.paymentOrder.findFirst.mockResolvedValue(null);

    await expect(
      service.createPayment(
        { id: 'user-1' } as never,
        { amount: '0.09', paymentMethod: 'ALIPAY' },
        'payment-idempotency-2',
      ),
    ).rejects.toThrow('充值金额必须在 0.1 至 100000 元之间');
  });

  it('accepts a provider QR action without passing a generic scene to the adapter', async () => {
    const { service, prisma, walletService, adapter, channels } = createService();
    const order = { ...makeOrder(PaymentOrderStatus.CREATED), scene: 'WEB' as const };
    prisma.paymentOrder.findFirst.mockResolvedValue(null);
    prisma.paymentOrder.create.mockResolvedValue(order);
    prisma.paymentOrder.findUnique.mockResolvedValue({
      ...order,
      status: PaymentOrderStatus.PENDING,
      metadata: {
        action: { type: 'QR_CODE', content: 'weixin://qr-code' },
        actionGeneratedAt: new Date().toISOString(),
      },
    });
    adapter.createPayment.mockResolvedValue({
      action: { type: 'QR_CODE', content: 'weixin://qr-code' },
      legacyScene: 'QR',
    });

    await expect(
      service.createPayment(
        { id: order.userId } as never,
        { amount: '10.00', paymentMethod: 'ALIPAY' },
        'payment-idempotency-redirect-only',
      ),
    ).resolves.toMatchObject({
      orderNo: order.orderNo,
      status: PaymentOrderStatus.PENDING,
      action: { type: 'QR_CODE', content: 'weixin://qr-code' },
    });

    expect(channels.getUsableChannelForMethod).toHaveBeenCalledWith('ALIPAY');
    expect(adapter.createPayment).toHaveBeenCalledWith(
      expect.anything(),
      expect.not.objectContaining({ scene: expect.anything() }),
      {},
    );
    expect(walletService.recharge).not.toHaveBeenCalled();
  });

  it('rejects an unsafe provider redirect URL before exposing it to the browser', async () => {
    const { service, prisma, adapter } = createService();
    const order = { ...makeOrder(PaymentOrderStatus.CREATED), scene: 'WEB' as const };
    prisma.paymentOrder.findFirst.mockResolvedValue(null);
    prisma.paymentOrder.create.mockResolvedValue(order);
    adapter.createPayment.mockResolvedValue({
      action: { type: 'REDIRECT_URL', url: 'javascript:alert(document.domain)' },
    });

    await expect(
      service.createPayment(
        { id: order.userId } as never,
        { amount: '10.00', paymentMethod: 'ALIPAY' },
        'payment-idempotency-unsafe-redirect',
      ),
    ).rejects.toThrow('当前支付方式未返回可用的支付动作');

    expect(prisma.paymentOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: PaymentOrderStatus.FAILED }),
    }));
  });

  it('requires an exact amount and currency before crediting a successful payment', async () => {
    const { service, prisma, walletService, adapter } = createService();
    const order = makeOrder();
    prisma.paymentOrder.findFirst.mockResolvedValueOnce(order);
    adapter.queryPayment.mockResolvedValue({
      status: 'SUCCESS',
      orderNo: order.orderNo,
      providerTradeNo: 'T-wrong-currency',
      amount: '10.00',
      currency: 'USD',
    });

    await expect(service.syncOrder(order.userId, order.orderNo)).rejects.toMatchObject({
      code: PaymentErrorCode.PAYMENT_CURRENCY_MISMATCH,
    } satisfies Partial<PaymentChannelError>);
    expect(walletService.recharge).not.toHaveBeenCalled();
  });

  it.each(['10.01', 'NaN'])('rejects an invalid coupon payer amount (%s)', async (payerAmount) => {
    const { service, prisma, walletService, adapter } = createService();
    const order = makeOrder();
    prisma.paymentOrder.findFirst.mockResolvedValueOnce(order);
    adapter.queryPayment.mockResolvedValue({
      status: 'SUCCESS',
      orderNo: order.orderNo,
      amount: '10.00',
      payerAmount,
      currency: 'CNY',
      paidAt: new Date(),
    });

    await expect(service.syncOrder(order.userId, order.orderNo)).rejects.toMatchObject({
      code: PaymentErrorCode.PAYMENT_AMOUNT_MISMATCH,
    });
    expect(walletService.recharge).not.toHaveBeenCalled();
  });

  it('does not revive a closed order from a later successful query', async () => {
    const { service, prisma, walletService, adapter } = createService();
    const order = makeOrder(PaymentOrderStatus.CLOSED);
    prisma.paymentOrder.findFirst.mockResolvedValueOnce(order);
    adapter.queryPayment.mockResolvedValue({
      status: 'SUCCESS',
      orderNo: order.orderNo,
      providerTradeNo: 'T-late-paid',
      amount: '10.00',
      currency: 'CNY',
    });

    await expect(service.syncOrder(order.userId, order.orderNo)).rejects.toMatchObject({
      code: PaymentErrorCode.PAYMENT_ALREADY_CLOSED,
    } satisfies Partial<PaymentChannelError>);
    expect(walletService.recharge).not.toHaveBeenCalled();
  });

  it('expires stale orders before returning them', async () => {
    const { service, prisma, adapter, walletService } = createService();
    const order = {
      ...makeOrder(),
      expireAt: new Date(Date.now() - 1_000),
    };
    prisma.paymentOrder.findFirst.mockResolvedValue(order);
    prisma.paymentOrder.updateMany.mockResolvedValue({ count: 1 });

    await expect(service.getOrder(order.userId, order.orderNo)).resolves.toMatchObject({
      status: PaymentOrderStatus.EXPIRED,
    });
    expect(prisma.paymentOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: order.id,
        status: { in: [PaymentOrderStatus.CREATED, PaymentOrderStatus.PENDING] },
        paidAt: null,
        expireAt: { lte: expect.any(Date) },
      }),
      data: { status: PaymentOrderStatus.EXPIRED },
    }));
    expect(adapter.queryPayment).not.toHaveBeenCalled();
    expect(walletService.recharge).not.toHaveBeenCalled();
  });

  it('returns only the current user\'s unexpired payable orders with pagination', async () => {
    const { service, prisma } = createService();
    const order = makeOrder();
    prisma.paymentOrder.findMany.mockResolvedValue([order]);
    prisma.paymentOrder.count.mockResolvedValue(1);

    await expect(
      service.listOrders(order.userId, { status: 'PENDING', page: 2, limit: 5, sortBy: 'expireAt', sortOrder: 'asc' }),
    ).resolves.toMatchObject({
      items: [{ orderNo: order.orderNo, status: PaymentOrderStatus.PENDING }],
      total: 1,
      page: 2,
      limit: 5,
      totalPages: 1,
    });

    expect(prisma.paymentOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        userId: order.userId,
        status: { in: [PaymentOrderStatus.CREATED, PaymentOrderStatus.PENDING] },
        paidAt: null,
      }),
      data: { status: PaymentOrderStatus.EXPIRED },
    }));
    expect(prisma.paymentOrder.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        userId: order.userId,
        status: { in: [PaymentOrderStatus.PENDING] },
        paidAt: null,
      }),
      orderBy: { expireAt: 'asc' },
      skip: 5,
      take: 5,
    }));
  });

  it('rejects an expired callback without a provider-confirmed payment timestamp', async () => {
    const { service, prisma, walletService, adapter } = createService();
    const order = {
      ...makeOrder(),
      expireAt: new Date(Date.now() - 1_000),
    };
    adapter.parseNotification.mockResolvedValue({
      eventId: 'late-payment-event',
      orderNo: order.orderNo,
      providerTradeNo: 'T-late-paid',
      status: 'SUCCESS',
      amount: '10.00',
      currency: 'CNY',
    });
    prisma.paymentCallbackEvent.findUnique.mockResolvedValue(null);
    prisma.paymentOrder.findUnique.mockResolvedValue(order);
    prisma.paymentOrder.updateMany.mockResolvedValue({ count: 1 });

    await expect(service.processNotification(order.channelId, {
      headers: {},
      rawBody: Buffer.from('late-payment'),
      body: {},
      method: 'POST',
    })).resolves.toEqual({ body: 'fail' });

    expect(walletService.recharge).not.toHaveBeenCalled();
    expect(prisma.paymentCallbackEvent.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ errorMessage: expect.stringContaining('未提供可核验的支付时间') }),
    }));
  });

  it('credits a delayed callback when the provider confirms payment before expiry', async () => {
    const { service, prisma, walletService, adapter } = createService();
    const order = {
      ...makeOrder(),
      expireAt: new Date(Date.now() - 1_000),
    };
    const paidAt = new Date(order.expireAt.getTime() - 500);
    adapter.parseNotification.mockResolvedValue({
      eventId: 'late-but-on-time-event',
      orderNo: order.orderNo,
      providerTradeNo: 'T-late-on-time',
      status: 'SUCCESS',
      amount: '10.00',
      currency: 'CNY',
      paidAt,
    });
    prisma.paymentCallbackEvent.findUnique.mockResolvedValue(null);
    prisma.paymentOrder.findUnique
      .mockResolvedValueOnce({ ...order, status: PaymentOrderStatus.EXPIRED })
      .mockResolvedValueOnce({ ...order, status: PaymentOrderStatus.SUCCEEDED, paidAt });
    prisma.paymentOrder.updateMany.mockResolvedValue({ count: 1 });
    prisma.paymentOrder.findFirst.mockResolvedValue({ ...order, status: PaymentOrderStatus.SUCCEEDED, paidAt });
    walletService.recharge.mockResolvedValue({});

    await expect(service.processNotification(order.channelId, {
      headers: {},
      rawBody: Buffer.from('late-but-on-time'),
      body: {},
      method: 'POST',
    })).resolves.toEqual({ body: 'success' });

    expect(walletService.recharge).toHaveBeenCalledTimes(1);
    expect(prisma.paymentOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        status: { in: [PaymentOrderStatus.CREATED, PaymentOrderStatus.PENDING, PaymentOrderStatus.EXPIRED] },
        OR: [{ expireAt: null }, { expireAt: { gte: paidAt } }],
      }),
    }));
  });

  it('reuses a saved redirect action without creating a second payment order', async () => {
    const { service, prisma, adapter, channels } = createService();
    const order = {
      ...makeOrder(),
      metadata: {
        action: { type: 'REDIRECT_URL', url: 'https://pay.example.com/orders/1' },
        actionGeneratedAt: new Date().toISOString(),
      } as never,
    };
    prisma.paymentOrder.findFirst.mockResolvedValue(order);

    await expect(service.resumePayment(order.userId, order.orderNo)).resolves.toMatchObject({
      orderNo: order.orderNo,
      action: { type: 'REDIRECT_URL', url: 'https://pay.example.com/orders/1' },
    });

    expect(adapter.createPayment).not.toHaveBeenCalled();
    expect(prisma.paymentOrder.create).not.toHaveBeenCalled();
    expect(channels.getUsableChannel).toHaveBeenCalledWith(order.channelId, order.paymentMethod, order.channelConfigVersion);
  });

  it('regenerates a missing action with the same original order snapshot', async () => {
    const { service, prisma, adapter } = createService();
    const order = { ...makeOrder(), scene: 'WEB' as const, metadata: null };
    const action = { type: 'HTML_FORM' as const, html: '<form></form>' };
    prisma.paymentOrder.findFirst.mockResolvedValue(order);
    prisma.paymentOrder.updateMany.mockResolvedValue({ count: 1 });
    prisma.paymentOrder.findUnique.mockResolvedValue({
      ...order,
      metadata: { action },
    });
    adapter.createPayment.mockResolvedValue({ providerTradeNo: 'T-regenerated', action });

    await expect(service.resumePayment(order.userId, order.orderNo, '203.0.113.4')).resolves.toMatchObject({
      orderNo: order.orderNo,
      action,
    });

    expect(adapter.createPayment).toHaveBeenCalledWith(
      expect.objectContaining({ orderNo: order.orderNo, clientIp: '203.0.113.4' }),
      expect.objectContaining({
        amount: order.amount,
        paymentMethod: order.paymentMethod,
        subject: order.subject,
      }),
      {},
    );
    expect(prisma.paymentOrder.create).not.toHaveBeenCalled();
    expect(prisma.paymentOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: order.id }),
      data: expect.objectContaining({
        status: PaymentOrderStatus.PENDING,
        providerTradeNo: 'T-regenerated',
        metadata: expect.objectContaining({ action, actionGeneratedAt: expect.any(String) }),
      }),
    }));
  });

  it('refreshes a legacy saved action instead of returning an action with no generation timestamp', async () => {
    const { service, prisma, adapter, channels } = createService();
    const legacyAction = { type: 'REDIRECT_URL' as const, url: 'https://pay.example.com/legacy' };
    const action = { type: 'REDIRECT_URL' as const, url: 'https://pay.example.com/fresh' };
    const order = {
      ...makeOrder(),
      scene: 'WEB' as const,
      metadata: { action: legacyAction } as never,
    };
    prisma.paymentOrder.findFirst.mockResolvedValue(order);
    prisma.paymentOrder.updateMany.mockResolvedValue({ count: 1 });
    prisma.paymentOrder.findUnique.mockResolvedValue({
      ...order,
      metadata: { action, actionGeneratedAt: new Date().toISOString() },
    });
    adapter.createPayment.mockResolvedValue({ providerTradeNo: 'T-refreshed', action });

    await expect(service.resumePayment(order.userId, order.orderNo)).resolves.toMatchObject({ action });

    expect(channels.getUsableChannel).toHaveBeenCalledWith(order.channelId, order.paymentMethod, order.channelConfigVersion);
    expect(adapter.createPayment).toHaveBeenCalledWith(
      expect.objectContaining({ orderNo: order.orderNo }),
      expect.objectContaining({ amount: order.amount }),
      {},
    );
    expect(prisma.paymentOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: PaymentOrderStatus.PENDING,
        providerTradeNo: 'T-refreshed',
        metadata: expect.objectContaining({ action, actionGeneratedAt: expect.any(String) }),
      }),
    }));
  });

  it('keeps the original order pending when regenerated payment action fails', async () => {
    const { service, prisma, adapter } = createService();
    const order = { ...makeOrder(), scene: 'WEB' as const, metadata: null };
    prisma.paymentOrder.findFirst.mockResolvedValue(order);
    prisma.paymentOrder.updateMany.mockResolvedValue({ count: 1 });
    adapter.createPayment.mockRejectedValue(
      new PaymentChannelError(PaymentErrorCode.CHANNEL_REQUEST_FAILED, 'channel unavailable'),
    );

    await expect(service.resumePayment(order.userId, order.orderNo)).rejects.toThrow('channel unavailable');

    expect(prisma.paymentOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ paidAt: null }),
      data: expect.objectContaining({ status: PaymentOrderStatus.PENDING }),
    }));
  });

  it('does not expire or resume an active order already claimed by a confirmed payment', async () => {
    const { service, prisma, adapter, channels } = createService();
    const order = {
      ...makeOrder(),
      paidAt: new Date(),
      paidAmount: new Decimal('10.00'),
      expireAt: new Date(Date.now() - 1_000),
    };
    prisma.paymentOrder.findFirst.mockResolvedValue(order);

    await expect(service.resumePayment(order.userId, order.orderNo)).rejects.toThrow('正在入账');

    expect(prisma.paymentOrder.updateMany).not.toHaveBeenCalled();
    expect(channels.getUsableChannel).not.toHaveBeenCalled();
    expect(adapter.createPayment).not.toHaveBeenCalled();
  });

  it('re-drives idempotent wallet credit when another handler already claimed paidAt', async () => {
    const { service, prisma, walletService, adapter } = createService();
    const order = makeOrder();
    const paidAt = new Date();
    const claimedOrder = {
      ...order,
      providerTradeNo: 'T-claimed',
      paidAmount: new Decimal('10.00'),
      paidAt,
    };
    prisma.paymentOrder.findFirst
      .mockResolvedValueOnce(order)
      .mockResolvedValueOnce({ ...claimedOrder, status: PaymentOrderStatus.SUCCEEDED });
    prisma.paymentOrder.findUnique.mockResolvedValue(claimedOrder);
    prisma.paymentOrder.updateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 });
    adapter.queryPayment.mockResolvedValue({
      status: 'SUCCESS',
      orderNo: order.orderNo,
      providerTradeNo: 'T-duplicate',
      amount: '10.00',
      currency: 'CNY',
    });
    walletService.recharge.mockResolvedValue({});

    await expect(service.syncOrder(order.userId, order.orderNo)).resolves.toMatchObject({
      status: PaymentOrderStatus.SUCCEEDED,
    });

    expect(walletService.recharge).toHaveBeenCalledWith(
      order.userId,
      100,
      `支付充值 ${order.orderNo}`,
      `payment:recharge:${order.orderNo}`,
      expect.objectContaining({ providerTradeNo: 'T-claimed', paidAt: paidAt.toISOString() }),
    );
    expect(prisma.paymentOrder.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({ paidAt: { not: null } }),
      data: expect.objectContaining({ status: PaymentOrderStatus.SUCCEEDED }),
    }));
  });

  it('credits once for an explicitly confirmed payment', async () => {
    const { service, prisma, walletService, adapter } = createService();
    const order = makeOrder();
    prisma.paymentOrder.findFirst
      .mockResolvedValueOnce(order)
      .mockResolvedValueOnce({ ...order, status: PaymentOrderStatus.SUCCEEDED });
    adapter.queryPayment.mockResolvedValue({
      status: 'SUCCESS',
      orderNo: order.orderNo,
      providerTradeNo: 'T-paid',
      amount: '10.00',
      payerAmount: '8.00',
      currency: 'CNY',
      paidAt: new Date(),
    });
    prisma.paymentOrder.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 });
    walletService.recharge.mockResolvedValue({});

    await expect(service.syncOrder(order.userId, order.orderNo)).resolves.toMatchObject({
      status: PaymentOrderStatus.SUCCEEDED,
    });
    expect(walletService.recharge).toHaveBeenCalledWith(
      order.userId,
      100,
      `支付充值 ${order.orderNo}`,
      `payment:recharge:${order.orderNo}`,
      expect.objectContaining({
        orderNo: order.orderNo,
        providerTradeNo: 'T-paid',
        orderAmountCny: '10',
        paidAmountCny: '10',
        payerAmountCny: '8',
        exchangeRate: '10',
        photonAmount: '100',
        paymentMethod: 'ALIPAY',
        channelName: '测试易支付',
        status: PaymentOrderStatus.SUCCEEDED,
        paidAt: expect.any(String),
      }),
    );
    expect(prisma.paymentOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: order.id,
        status: { in: [PaymentOrderStatus.CREATED, PaymentOrderStatus.PENDING, PaymentOrderStatus.EXPIRED] },
        paidAt: null,
      }),
    }));
    expect(prisma.paymentOrder.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({ paidAt: { not: null } }),
      data: expect.objectContaining({ status: PaymentOrderStatus.SUCCEEDED }),
    }));
  });

  it('does not process a notification when channel signature validation fails', async () => {
    const { service, prisma, walletService, adapter } = createService();
    adapter.parseNotification.mockRejectedValue(new PaymentChannelError(PaymentErrorCode.SIGNATURE_INVALID, 'invalid'));
    adapter.buildNotificationResponse.mockReturnValue({ body: 'fail' });

    await expect(service.processNotification('channel-1', {
      headers: {},
      rawBody: Buffer.from('invalid'),
      body: {},
      method: 'POST',
    })).resolves.toEqual({ body: 'fail' });
    expect(walletService.recharge).not.toHaveBeenCalled();
    expect(prisma.paymentCallbackEvent.create).not.toHaveBeenCalled();
  });

  it('processes SUCCESS after an earlier PENDING callback with the same provider trade number', async () => {
    const { service, prisma, walletService, adapter } = createService();
    const order = makeOrder();
    adapter.parseNotification
      .mockResolvedValueOnce({
        eventId: 'T-state-transition',
        orderNo: order.orderNo,
        providerTradeNo: 'T-state-transition',
        status: 'PENDING',
        amount: '10.00',
        currency: 'CNY',
      })
      .mockResolvedValueOnce({
        eventId: 'T-state-transition',
        orderNo: order.orderNo,
        providerTradeNo: 'T-state-transition',
        status: 'SUCCESS',
        amount: '10.00',
        currency: 'CNY',
      });
    prisma.paymentCallbackEvent.findUnique.mockResolvedValue(null);
    prisma.paymentOrder.findUnique.mockResolvedValue(order);
    prisma.paymentOrder.updateMany.mockResolvedValue({ count: 1 });
    walletService.recharge.mockResolvedValue({});
    const request = {
      headers: {},
      rawBody: Buffer.from('state-transition'),
      body: {},
      method: 'POST' as const,
    };

    await expect(service.processNotification(order.channelId, request)).resolves.toEqual({ body: 'success' });
    await expect(service.processNotification(order.channelId, request)).resolves.toEqual({ body: 'success' });

    expect(prisma.paymentCallbackEvent.create).toHaveBeenNthCalledWith(1, expect.objectContaining({
      data: expect.objectContaining({ eventKey: 'T-state-transition:PENDING' }),
    }));
    expect(prisma.paymentCallbackEvent.create).toHaveBeenNthCalledWith(2, expect.objectContaining({
      data: expect.objectContaining({ eventKey: 'T-state-transition:SUCCESS' }),
    }));
    expect(walletService.recharge).toHaveBeenCalledTimes(1);
  });

  it('matches a notification to the retained configuration version stored on its order', async () => {
    const { service, prisma, channels, adapter } = createService();
    const order = makeOrder();
    channels.getNotificationCandidates.mockResolvedValue([
      { channel: order.channel, adapter, version: 2, config: { version: 'new' } },
      { channel: order.channel, adapter, version: 1, config: { version: 'old' } },
    ]);
    adapter.parseNotification.mockResolvedValue({
      eventId: 'old-version-event',
      orderNo: order.orderNo,
      status: 'PENDING',
    });
    prisma.paymentOrder.findUnique.mockResolvedValue(order);
    prisma.paymentCallbackEvent.findUnique.mockResolvedValue(null);

    await expect(service.processNotification(order.channelId, {
      headers: {}, rawBody: Buffer.from('versioned-callback'), body: {}, method: 'POST',
    })).resolves.toEqual({ body: 'success' });

    expect(adapter.parseNotification).toHaveBeenNthCalledWith(1, expect.anything(), { version: 'new' });
    expect(adapter.parseNotification).toHaveBeenNthCalledWith(2, expect.anything(), { version: 'old' });
    expect(prisma.paymentOrder.findUnique).toHaveBeenCalledTimes(2);
  });

  it('requires a matching server-side Epay query before crediting submit.php callbacks', async () => {
    const { service, prisma, walletService, adapter, channels, redis } = createService();
    redis.isRateLimited.mockResolvedValue(true);
    const order = makeOrder();
    channels.getNotificationCandidates.mockResolvedValue([{
      channel: order.channel,
      adapter,
      version: order.channelConfigVersion,
      config: { createEndpoint: 'submit.php', pid: '10001' },
    }]);
    adapter.parseNotification.mockResolvedValue({
      eventId: 'submit-callback-event',
      orderNo: order.orderNo,
      providerTradeNo: 'T-submit',
      paymentMethod: 'ALIPAY',
      status: 'SUCCESS',
      amount: '10.00',
      currency: 'CNY',
    });
    adapter.queryPayment.mockResolvedValue({
      status: 'SUCCESS',
      orderNo: order.orderNo,
      merchantId: '10001',
      paymentMethod: 'ALIPAY',
      providerTradeNo: 'T-submit',
      amount: '10.00',
      currency: 'CNY',
    });
    prisma.paymentCallbackEvent.findUnique.mockResolvedValue(null);
    prisma.paymentOrder.findUnique.mockResolvedValue(order);
    prisma.paymentOrder.updateMany.mockResolvedValue({ count: 1 });
    walletService.recharge.mockResolvedValue({});

    await expect(service.processNotification(order.channelId, {
      headers: {},
      rawBody: Buffer.from('submit-callback'),
      body: {},
      method: 'POST',
    })).resolves.toEqual({ body: 'success' });

    expect(adapter.queryPayment).toHaveBeenCalledWith({
      orderNo: order.orderNo,
      providerTradeNo: 'T-submit',
    }, { createEndpoint: 'submit.php', pid: '10001' });
    expect(walletService.recharge).toHaveBeenCalledTimes(1);
    expect(redis.isRateLimited).not.toHaveBeenCalled();
  });

  it('does not credit a submit.php callback if server-side Epay query does not confirm payment', async () => {
    const { service, prisma, walletService, adapter, channels } = createService();
    const order = makeOrder();
    channels.getNotificationCandidates.mockResolvedValue([{
      channel: order.channel,
      adapter,
      version: order.channelConfigVersion,
      config: { createEndpoint: 'submit.php', pid: '10001' },
    }]);
    adapter.parseNotification.mockResolvedValue({
      eventId: 'submit-unconfirmed-event',
      orderNo: order.orderNo,
      status: 'SUCCESS',
      amount: '10.00',
      currency: 'CNY',
    });
    adapter.queryPayment.mockResolvedValue({ status: 'PENDING', orderNo: order.orderNo, merchantId: '10001' });
    prisma.paymentCallbackEvent.findUnique.mockResolvedValue(null);
    prisma.paymentOrder.findUnique.mockResolvedValue(order);

    await expect(service.processNotification(order.channelId, {
      headers: {},
      rawBody: Buffer.from('submit-unconfirmed'),
      body: {},
      method: 'POST',
    })).resolves.toEqual({ body: 'fail' });

    expect(walletService.recharge).not.toHaveBeenCalled();
    expect(prisma.paymentOrder.updateMany).not.toHaveBeenCalled();
  });
});
