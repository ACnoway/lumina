import { HttpException } from '@nestjs/common';
import { User } from '@prisma/client';
import { Request, Response } from 'express';
import { EventEmitter } from 'events';
import { SupportController } from './support.controller';
import { SupportService } from './support.service';

function connection() {
  const request = new EventEmitter();
  const response = Object.assign(new EventEmitter(), {
    status: jest.fn(),
    setHeader: jest.fn(),
    flushHeaders: jest.fn(),
    write: jest.fn(),
    writableEnded: false,
  });
  return { request: request as Request, response: response as unknown as Response };
}

describe('support SSE connection limits', () => {
  const user = { id: 'user-1' } as User;
  const unsubscribe = jest.fn();
  const support = {
    getUserConversation: jest.fn(),
    subscribe: jest.fn(),
  };
  let controller: SupportController;

  beforeEach(() => {
    jest.resetAllMocks();
    unsubscribe.mockResolvedValue(undefined);
    support.getUserConversation.mockResolvedValue({ id: 'conversation-1' });
    support.subscribe.mockResolvedValue(unsubscribe);
    controller = new SupportController(support as unknown as SupportService);
  });

  it('counts user and admin streams together and releases capacity after disconnect', async () => {
    const first = connection();
    const second = connection();
    const third = connection();
    await controller.conversationEvents(user, first.request, first.response);
    await controller.adminEvents(user, second.request, second.response);
    await controller.conversationEvents(user, third.request, third.response);
    const blocked = connection();
    await expect(controller.adminEvents(user, blocked.request, blocked.response)).rejects.toMatchObject({ status: 429 });
    expect(support.subscribe).toHaveBeenCalledTimes(3);

    first.response.emit('close');
    await Promise.resolve();
    await controller.adminEvents(user, blocked.request, blocked.response);
    expect(support.subscribe).toHaveBeenCalledTimes(4);
    second.response.emit('close');
    third.response.emit('close');
    blocked.response.emit('close');
  });

  it('holds a slot until a disconnected pending subscription has actually closed', async () => {
    let finishSubscription!: (value: () => Promise<void>) => void;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    support.subscribe.mockImplementationOnce(() => {
      markStarted();
      return new Promise((resolve) => { finishSubscription = resolve; });
    });
    const pending = connection();
    const opening = controller.conversationEvents(user, pending.request, pending.response);
    await started;
    pending.response.emit('close');
    const active = [connection(), connection()];
    for (const stream of active) await controller.conversationEvents(user, stream.request, stream.response);
    const blocked = connection();
    await expect(controller.conversationEvents(user, blocked.request, blocked.response)).rejects.toBeInstanceOf(HttpException);
    finishSubscription(unsubscribe);
    await opening;
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    await controller.conversationEvents(user, blocked.request, blocked.response);
    for (const stream of active) stream.response.emit('close');
    blocked.response.emit('close');
  });

  it('releases the slot after subscription setup fails', async () => {
    support.subscribe.mockRejectedValueOnce(new Error('redis unavailable'));
    const failed = connection();
    await expect(controller.conversationEvents(user, failed.request, failed.response)).rejects.toThrow('redis unavailable');
    const streams = [connection(), connection(), connection()];
    for (const stream of streams) await controller.conversationEvents(user, stream.request, stream.response);
    expect(support.subscribe).toHaveBeenCalledTimes(4);
    for (const stream of streams) stream.response.emit('close');
  });

  it('caps the total number of connections per backend instance', async () => {
    const streams = Array.from({ length: 200 }, connection);
    for (let index = 0; index < streams.length; index++) {
      await controller.adminEvents({ id: `user-${index}` } as User, streams[index].request, streams[index].response);
    }
    const blocked = connection();
    await expect(controller.adminEvents({ id: 'another-user' } as User, blocked.request, blocked.response))
      .rejects.toMatchObject({ status: 429 });
    expect(support.subscribe).toHaveBeenCalledTimes(200);
    for (const stream of streams) stream.response.emit('close');
  });
});
