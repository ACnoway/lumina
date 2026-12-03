import { createImageDownloadAgent, isPublicImageAddress } from './safe-image-download';

describe('safe image download targets', () => {
  it.each([
    ['127.0.0.1', false], ['10.0.0.1', false], ['169.254.169.254', false],
    ['100.64.0.1', false], ['192.168.1.1', false], ['198.18.0.1', false],
    ['224.0.0.1', false], ['8.8.8.8', true], ['::1', false], ['fc00::1', false],
    ['fe80::1', false], ['::ffff:127.0.0.1', false], ['2001:db8::1', false],
    ['2002:0808:0808::1', false], ['2606:4700:4700::1111', true],
  ])('classifies %s', (address, expected) => {
    expect(isPublicImageAddress(address)).toBe(expected);
  });

  it.each([
    ['http://images.example.com/a', 'images.example.com'],
    ['https://images.example.com.evil.test/a', 'images.example.com'],
    ['https://user@images.example.com/a', 'images.example.com'],
    ['https://images.example.com:444/a', 'images.example.com'],
    ['https://images.example.com./a', 'images.example.com.'],
    ['https://127.0.0.1/a', '127.0.0.1'],
    ['https://images.example.com/a', ''],
  ])('rejects untrusted or invalid URL %s', async (url, allowedHosts) => {
    const resolve = jest.fn();
    await expect(createImageDownloadAgent(url, allowedHosts, resolve)).rejects.toThrow();
    expect(resolve).not.toHaveBeenCalled();
  });

  it('rejects DNS answers containing private addresses even alongside public answers', async () => {
    await expect(createImageDownloadAgent('https://images.example.com/a', 'images.example.com', async () => [
      { address: '8.8.8.8', family: 4 }, { address: '127.0.0.1', family: 4 },
    ])).rejects.toThrow('解析结果不安全');
  });

  it('pins the checked DNS answer for connection lookup', async () => {
    const resolve = jest.fn().mockResolvedValue([{ address: '8.8.8.8', family: 4 }]);
    const agent = await createImageDownloadAgent('https://images.example.com/a?signature=ok', 'images.example.com', resolve);
    const lookup = agent.options.lookup!;
    const callback = jest.fn();
    lookup('images.example.com', { all: true }, callback);
    expect(callback).toHaveBeenCalledWith(null, [{ address: '8.8.8.8', family: 4 }]);
    lookup('other.example.com', {}, callback);
    expect(callback).toHaveBeenLastCalledWith(expect.any(Error), '', 0);
    expect(resolve).toHaveBeenCalledTimes(1);
  });
});
