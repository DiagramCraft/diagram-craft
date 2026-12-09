import { afterEach, beforeEach, describe, test, expect, vi } from 'vitest';
import { parseMarkdown, markdownToHTML, markdownToPlainText } from './index';
import { TokenStream } from './token-stream';

describe('Markdown Parser', () => {
  test('should parse simple text', () => {
    const result = parseMarkdown('Hello world');
    expect(result).toHaveLength(1);
    expect(result[0]!.type).toBe('paragraph');
  });

  test('should parse headers', () => {
    const result = parseMarkdown('# Header 1\n## Header 2');
    // Filter out any empty paragraphs that might be created
    const headings = result.filter(node => node.type === 'heading');
    expect(headings).toHaveLength(2);
    expect(headings[0]!.type).toBe('heading');
    expect(headings[0]!.level).toBe(1);
    expect(headings[1]!.type).toBe('heading');
    expect(headings[1]!.level).toBe(2);
  });

  test('should convert to HTML', () => {
    const html = markdownToHTML('# Hello\n\nThis is **bold** text.');
    expect(html).toContain('<h1>');
    expect(html).toContain('<strong>');
    expect(html).toContain('<p>');
  });

  describe('HTML blocks', () => {
    beforeEach(() => {
      const consume = TokenStream.prototype.consume;
      vi.spyOn(TokenStream.prototype, 'consume').mockImplementation(function (
        this: TokenStream,
        offset = 0
      ) {
        if (this.peek(offset).isEOS()) throw new Error('Consumed past the end of the token stream');
        return consume.call(this, offset);
      });
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    test.each(['<div', '<!--'])('keeps an opener at end of input as text (%s)', source => {
      expect(parseMarkdown(source)).toEqual([{ type: 'literal', value: source, verbatim: true }]);
    });

    test.each(['<div', '<!--'])('keeps the original source through EOF (%s)', opener => {
      const source = `${opener}\r\n\r\n  <span>&amp;</span> \\*text\\*  \n# Still text\n`;

      expect(parseMarkdown(`# Wiki title\n\n${source}`, 'gfm')).toEqual([
        { type: 'heading', level: 1, children: [{ type: 'literal', value: 'Wiki title' }] },
        { type: 'literal', value: source, verbatim: true }
      ]);
    });

    test.each([
      ['> <div\n> \\*text\\*', '<div\n\\*text\\*\n'],
      ['- <div\n  \\*text\\*', '<div\n\\*text\\*']
    ])('preserves the source inside nested text', (markdown, source) => {
      const [block] = parseMarkdown(markdown);
      const content = block?.type === 'list' ? block.children?.[0]?.children : block?.children;

      expect(content).toEqual([{ type: 'literal', value: source, verbatim: true }]);
    });

    test('escapes the recovered text when generating HTML', () => {
      expect(markdownToHTML('<div\n<span>&amp;</span>')).toBe(
        '&lt;div\n&lt;span&gt;&amp;amp;&lt;/span&gt;'
      );
    });

    test.each([
      ['<div\n class="note">\n</div>\n<div />', '<div class="note"></div><div />'],
      ['<!--\nnote\n\n-->', '<!--\nnote\n\n-->\n']
    ])('renders terminated HTML and parses the following heading', (source, html) => {
      const markdown = `${source}\n\n# Next`;

      expect(parseMarkdown(markdown).map(node => node.type)).toEqual(['html', 'heading']);
      expect(markdownToHTML(markdown)).toBe(`${html}<h1>Next</h1>`);
    });
  });

  test('should convert to plain text', () => {
    const text = markdownToPlainText('# Hello\n\nThis is **bold** text.');
    expect(text).toBe('Hello\n\nThis is bold text.');
  });

  test('should handle code blocks', () => {
    const result = parseMarkdown('```\ncode here\n```');
    expect(result[0]!.type).toBe('code');
  });

  test('should handle inline code', () => {
    const html = markdownToHTML('This is `inline code` here.');
    expect(html).toContain('<code>');
  });

  test('should handle links', () => {
    const html = markdownToHTML('[Link text](http://example.com)');
    expect(html).toContain('<a href="http://example.com">');
    expect(html).toContain('Link text');
  });

  test('parses checklist state without including the marker in the item text', () => {
    const result = parseMarkdown('- [x] Done\n- [ ] Not done', 'gfm');
    const list = result[0];

    expect(list?.type).toBe('list');
    if (list?.type !== 'list') return;

    expect(list.children).toEqual([
      expect.objectContaining({
        type: 'item',
        checked: true,
        children: [{ type: 'literal', value: 'Done' }]
      }),
      expect.objectContaining({
        type: 'item',
        checked: false,
        children: [{ type: 'literal', value: 'Not done' }]
      })
    ]);
  });

  test('keeps bracket-prefixed list items as regular list items', () => {
    const result = parseMarkdown('- [note] Keep this marker', 'gfm');
    const list = result[0];

    expect(list?.type).toBe('list');
    if (list?.type !== 'list') return;
    expect(list.children?.[0]).not.toHaveProperty('checked');
  });

  test.each(['-', '*', '+'])(
    'parses list items starting with emphasis after a "%s" marker',
    marker => {
      const result = parseMarkdown(
        `${marker} **Bold** — one\n${marker} *Italic* two\n${marker} plain`
      );

      expect(result).toHaveLength(1);
      const list = result[0];
      expect(list?.type).toBe('list');
      if (list?.type !== 'list') return;
      expect(list.children).toHaveLength(3);
      expect(list.children?.[0]?.children?.[0]?.type).toBe('strong');
    }
  );

  test('still treats marker-only lines as horizontal rulers', () => {
    for (const line of ['* * *', '- - -', '***', '---']) {
      expect(
        parseMarkdown(line).map(n => n.type),
        line
      ).toEqual(['hr']);
    }
  });

  test('renders checklist state to HTML', () => {
    const html = markdownToHTML('- [x] Done\n- [ ] Not done', 'gfm');

    expect(html).toContain('<ul class="task-list">');
    expect(html).toContain('<input type="checkbox" disabled checked />Done');
    expect(html).toContain('<input type="checkbox" disabled />Not done');
  });

  test('should handle emphasis', () => {
    const html = markdownToHTML('This is *italic* and **bold** text.');
    expect(html).toContain('<em>italic</em>');
    expect(html).toContain('<strong>bold</strong>');
  });

  test('parses multiple emphasis styles in one paragraph', () => {
    const markdown =
      'Plain text, **bold text**, *italic text*, ***bold italic text***, and ~~strikethrough text~~.';

    expect(markdownToHTML(markdown, 'gfm')).toBe(
      '<p>Plain text, <strong>bold text</strong>, <em>italic text</em>, <em><strong>bold italic text</strong></em>, and <del>strikethrough text</del>.</p>'
    );
  });

  test('should handle small text with extended parser', () => {
    const html = markdownToHTML('-# small text', 'extended');
    expect(html).toContain('<small>small text</small>');
  });

  test('should handle small text with other paragraphs using extended parser', () => {
    const html = markdownToHTML('Normal text\n\n-# small text', 'extended');
    expect(html).toContain('<p>Normal text</p>');
    expect(html).toContain('<small>small text</small>');
  });

  test('should handle backslash line breaks', () => {
    const html = markdownToHTML('Line 1\\\nLine 2');
    expect(html).toContain('<br');
  });

  describe('table parsing', () => {
    test('parses a basic GFM table into a table node', () => {
      const result = parseMarkdown('| A | B |\n| --- | --- |\n| 1 | 2 |', 'gfm');
      expect(result[0]!.type).toBe('table');
    });

    test('produces header and body rows', () => {
      const result = parseMarkdown('| A | B |\n| --- | --- |\n| 1 | 2 |', 'gfm');
      const table = result[0]! as {
        type: 'table';
        children: Array<{ type: string; header?: boolean; children: unknown[] }>;
      };
      const rows = table.children;
      expect(rows[0]!.header).toBe(true);
      expect(rows[1]!.header).toBeFalsy();
    });

    test('detects column alignment', () => {
      const result = parseMarkdown('| A | B | C |\n| :--- | :---: | ---: |\n| 1 | 2 | 3 |', 'gfm');
      const table = result[0]! as {
        type: 'table';
        children: Array<{ children: Array<{ align?: string }> }>;
      };
      const headerCells = table.children[0]!.children;
      expect(headerCells[0]!.align).toBe('left');
      expect(headerCells[1]!.align).toBe('center');
      expect(headerCells[2]!.align).toBe('right');
    });

    test('renders to HTML with thead and tbody', () => {
      const html = markdownToHTML('| Name | Age |\n| --- | --- |\n| Alice | 30 |', 'gfm');
      expect(html).toContain('<table>');
      expect(html).toContain('<thead>');
      expect(html).toContain('<tbody>');
      expect(html).toContain('<th>');
      expect(html).toContain('<td>');
    });

    test('allows inline formatting inside cells', () => {
      const html = markdownToHTML('| **Bold** | *Italic* |\n| --- | --- |\n| x | y |', 'gfm');
      expect(html).toContain('<strong>Bold</strong>');
      expect(html).toContain('<em>Italic</em>');
    });

    test('does not treat a line with pipe but no separator row as a table', () => {
      const result = parseMarkdown('some | text', 'gfm');
      expect(result[0]!.type).toBe('paragraph');
    });
  });
});
