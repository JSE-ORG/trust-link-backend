import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { UpdateTagsDto } from './update-tags.dto';

function toDto(plain: Record<string, unknown>): UpdateTagsDto {
  return plainToInstance(UpdateTagsDto, plain);
}

async function errors(plain: Record<string, unknown>): Promise<string[]> {
  const dto = toDto(plain);
  const result = await validate(dto);
  return result.flatMap((e) => Object.values(e.constraints ?? {}));
}

describe('UpdateTagsDto', () => {
  it('accepts valid tags array', async () => {
    expect(await errors({ tags: ['wholesale', 'priority'] })).toHaveLength(0);
  });

  it('accepts empty tags array', async () => {
    expect(await errors({ tags: [] })).toHaveLength(0);
  });

  it('accepts single tag', async () => {
    expect(await errors({ tags: ['high-priority'] })).toHaveLength(0);
  });

  it('accepts up to 10 tags', async () => {
    const tags = Array.from({ length: 10 }, (_, i) => `tag${i}`);
    expect(await errors({ tags })).toHaveLength(0);
  });

  it('rejects more than 10 tags', async () => {
    const tags = Array.from({ length: 11 }, (_, i) => `tag${i}`);
    const errs = await errors({ tags });
    expect(errs.length).toBeGreaterThan(0);
    expect(errs.some((e) => /at most 10/i.test(e))).toBe(true);
  });

  it('rejects tag with uppercase letters', async () => {
    const errs = await errors({ tags: ['WHOLESALE'] });
    expect(errs.length).toBeGreaterThan(0);
    expect(errs.some((e) => /lowercase/i.test(e))).toBe(true);
  });

  it('rejects tag with special characters', async () => {
    const errs = await errors({ tags: ['whole@sale'] });
    expect(errs.length).toBeGreaterThan(0);
  });

  it('accepts tags with hyphens', async () => {
    expect(await errors({ tags: ['high-priority', 'next-day'] })).toHaveLength(
      0,
    );
  });

  it('accepts tags with digits', async () => {
    expect(await errors({ tags: ['tier1', 'v2', 'prod-123'] })).toHaveLength(0);
  });

  it('rejects empty tag string', async () => {
    const errs = await errors({ tags: [''] });
    expect(errs.length).toBeGreaterThan(0);
  });

  it('rejects tag longer than 30 chars', async () => {
    const errs = await errors({
      tags: ['this-is-a-very-long-tag-name-that-exceeds-thirty-characters'],
    });
    expect(errs.length).toBeGreaterThan(0);
  });

  it('rejects tag shorter than 1 char after trimming', async () => {
    const errs = await errors({ tags: ['-'] }); // Just a hyphen
    expect(errs.length).toBeGreaterThan(0);
  });

  it('requires tags to be an array', async () => {
    const errs = await errors({ tags: 'not-an-array' });
    expect(errs.length).toBeGreaterThan(0);
    expect(errs.some((e) => /array/i.test(e))).toBe(true);
  });

  it('rejects non-string array elements', async () => {
    const errs = await errors({ tags: ['valid', 123] });
    expect(errs.length).toBeGreaterThan(0);
  });
});
