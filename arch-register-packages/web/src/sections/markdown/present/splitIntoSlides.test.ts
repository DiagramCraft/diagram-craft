import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../widgets/shared/widgetRegistry', () => ({
  getWidgetDefinition: () => undefined,
  getWikiMdxComponents: () => ({})
}));

const { splitIntoSlides, clampSlideIndex } = await import('./splitIntoSlides');

describe('splitIntoSlides', () => {
  it('starts a new slide at each H1 and keeps the H1 as slide title', () => {
    const slides = splitIntoSlides('# One\n\ntext\n\n## Sub\n\n# Two\n\nmore', 'Page');
    expect(slides.map(s => s.title)).toEqual(['One', 'Two']);
    expect(slides[0]!.nodes.some(n => n.type === 'heading' && n.level === 2)).toBe(true);
  });

  it('turns content before the first H1 into a title slide', () => {
    const slides = splitIntoSlides('intro\n\n# One', 'Page');
    expect(slides.map(s => s.title)).toEqual(['Page', 'One']);
    expect(slides[0]!.nodes).toHaveLength(1);
  });

  it('returns a single title slide for a page without H1', () => {
    const slides = splitIntoSlides('just text', 'Page');
    expect(slides).toHaveLength(1);
    expect(slides[0]!.title).toBe('Page');
  });

  it('returns a title slide for an empty page', () => {
    expect(splitIntoSlides('', 'Page')).toHaveLength(1);
  });
});

describe('clampSlideIndex', () => {
  it('clamps into range', () => {
    expect(clampSlideIndex(-1, 3)).toBe(0);
    expect(clampSlideIndex(5, 3)).toBe(2);
    expect(clampSlideIndex(1, 3)).toBe(1);
    expect(clampSlideIndex(0, 0)).toBe(0);
  });
});
