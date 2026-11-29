import type { ASTNode } from '@diagram-craft/markdown';
import { parseMarkdownWithComponents } from '../preview/mdxMarkdown';
import { flattenNodeText } from '../preview/markdownAstUtils';

export type Slide = {
  title: string;
  nodes: ASTNode[];
};

// Each top-level H1 starts a new slide. Content before the first H1 becomes a title slide
// (headed by the page title) so that the page title is always the first thing shown.
export const splitNodesIntoSlides = (nodes: ASTNode[], pageTitle: string): Slide[] => {
  const slides: Slide[] = [];
  let current: Slide | undefined;
  const preamble: ASTNode[] = [];

  for (const node of nodes) {
    if (node.type === 'heading' && node.level === 1) {
      current = { title: flattenNodeText(node.children ?? []).trim(), nodes: [node] };
      slides.push(current);
    } else if (current) {
      current.nodes.push(node);
    } else {
      preamble.push(node);
    }
  }

  if (preamble.length > 0 || slides.length === 0) {
    slides.unshift({ title: pageTitle, nodes: preamble });
  }

  return slides;
};

export const splitIntoSlides = (body: string, pageTitle: string): Slide[] =>
  splitNodesIntoSlides(parseMarkdownWithComponents(body), pageTitle);

export const clampSlideIndex = (index: number, count: number): number =>
  Math.min(Math.max(index, 0), Math.max(count - 1, 0));
