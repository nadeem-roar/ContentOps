import { describe, expect, it } from 'vitest';
import { fileExtension, finalFileName, itemFolderPath, slugify } from './naming';

describe('slugify', () => {
  it('lowercases and hyphenates', () => {
    expect(slugify('Concierge Carousel: Nov')).toBe('concierge-carousel-nov');
  });

  it('collapses runs of punctuation and trims the edges', () => {
    expect(slugify('  ***Spring // Launch!!  ')).toBe('spring-launch');
  });

  it('caps length so Drive names stay readable, without a trailing hyphen', () => {
    expect(slugify('a'.repeat(200))).toHaveLength(60);
    expect(slugify(`${'a'.repeat(59)} b`)).toBe('a'.repeat(59));
  });
});

describe('fileExtension', () => {
  it('prefers the extension on the original filename', () => {
    expect(fileExtension('hero.PNG', 'image/jpeg')).toBe('png');
  });

  it('falls back to the mime type when the name has none', () => {
    expect(fileExtension('hero', 'video/quicktime')).toBe('mov');
  });

  it('falls back to bin for an unknown type', () => {
    expect(fileExtension('hero', 'application/x-unknown')).toBe('bin');
  });
});

describe('itemFolderPath', () => {
  it('files by delivery month', () => {
    expect(
      itemFolderPath({ title: 'Audience creator reel', delivery_due: '2026-11-03', publish_at: null }),
    ).toEqual(['2026', '11 November', 'audience-creator-reel']);
  });

  it('falls back to the publish date, then to Undated', () => {
    expect(
      itemFolderPath({ title: 'X', delivery_due: null, publish_at: '2026-12-01T09:00:00+11:00' }),
    ).toEqual(['2026', '12 December', 'x']);
    expect(itemFolderPath({ title: 'X', delivery_due: null, publish_at: null })).toEqual(['Undated', 'x']);
  });
});

describe('finalFileName', () => {
  it('is <item-slug>_final.<ext>', () => {
    expect(finalFileName('Fresh Faces: 29 Oct', 'Artboard 3.PNG')).toBe('fresh-faces-29-oct_final.png');
  });
});
