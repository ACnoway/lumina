import { ConfigService } from '@nestjs/config';
import { User } from '@prisma/client';
import { AuthService } from '../auth.service';
import { JwtStrategy } from './jwt.strategy';

describe('JWT session version', () => {
  const user = { id: 'user-1', status: 'ACTIVE', sessionVersion: 0 } as User;
  const auth = { validateUser: jest.fn() };
  const strategy = new JwtStrategy({ get: () => 'test-secret' } as unknown as ConfigService, auth as unknown as AuthService);

  beforeEach(() => auth.validateUser.mockResolvedValue(user));

  it('accepts legacy tokens and matching session versions', async () => {
    await expect(strategy.validate({ sub: user.id })).resolves.toBe(user);
    await expect(strategy.validate({ sub: user.id, sessionVersion: 0 })).resolves.toBe(user);
  });

  it('rejects old tokens after a credential change', async () => {
    auth.validateUser.mockResolvedValue({ ...user, sessionVersion: 1 });
    await expect(strategy.validate({ sub: user.id })).rejects.toThrow('登录状态已失效');
    await expect(strategy.validate({ sub: user.id, sessionVersion: 0 })).rejects.toThrow('登录状态已失效');
    await expect(strategy.validate({ sub: user.id, sessionVersion: 1 })).resolves.toMatchObject({ sessionVersion: 1 });
  });
});
