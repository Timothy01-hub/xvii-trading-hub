import React from 'react';

/**
 * Safely renders structured rich text (headings, bullet lists, numbered steps, bold inline spans)
 * purely via React JSX — never using dangerouslySetInnerHTML.
 */
function renderInlineBold(text: string): React.ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-[var(--text-primary)]">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export function RichTextBlocks({ content }: { content: string }) {
  const lines = content.split(/\r?\n/);
  const nodes: React.ReactNode[] = [];
  let listItems: string[] = [];

  const flushList = (keySuffix: number) => {
    if (listItems.length === 0) return;
    nodes.push(
      <ul key={`list-${keySuffix}`} className="list-disc pl-5 space-y-1.5 text-sm text-[var(--text-secondary)] leading-relaxed">
        {listItems.map((item, i) => (
          <li key={i}>{renderInlineBold(item)}</li>
        ))}
      </ul>
    );
    listItems = [];
  };

  lines.forEach((rawLine, idx) => {
    const line = rawLine.trim();
    if (!line) {
      flushList(idx);
      return;
    }

    if (line.startsWith('### ')) {
      flushList(idx);
      nodes.push(
        <h4 key={`h4-${idx}`} className="font-display text-base font-semibold text-[var(--text-primary)] pt-1">
          {renderInlineBold(line.slice(4))}
        </h4>
      );
    } else if (line.startsWith('## ')) {
      flushList(idx);
      nodes.push(
        <h3 key={`h3-${idx}`} className="font-display text-lg font-bold text-[var(--text-primary)] pt-1">
          {renderInlineBold(line.slice(3))}
        </h3>
      );
    } else if (line.startsWith('- ') || line.startsWith('* ')) {
      listItems.push(line.slice(2));
    } else {
      flushList(idx);
      nodes.push(
        <p key={`p-${idx}`} className="text-sm text-[var(--text-secondary)] leading-relaxed">
          {renderInlineBold(line)}
        </p>
      );
    }
  });

  flushList(lines.length);

  return <div className="space-y-3">{nodes}</div>;
}
