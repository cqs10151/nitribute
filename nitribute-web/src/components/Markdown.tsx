// 轻量级安全 Markdown 渲染：**加粗**、> 引用、- 列表、段落换行。
// 不使用 dangerouslySetInnerHTML，全部节点经 React 转义，杜绝 XSS。
import { useMemo, type ReactNode } from 'react';

interface MarkdownProps {
  text: string;
  className?: string;
}

function renderInline(text: string): Array<ReactNode> {
  // 仅支持 **加粗** 内联语法，其余按纯文本（React 自动转义）。
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, index) => {
    if (/^\*\*[^*]+\*\*$/.test(part)) {
      return <strong key={index}>{part.slice(2, -2)}</strong>;
    }
    return part;
  });
}

export function Markdown({ text, className }: MarkdownProps) {
  const nodes = useMemo(() => {
    const lines = String(text || '').split('\n');
    const blocks: Array<ReactNode> = [];
    let list: string[] = [];

    const flushList = () => {
      if (list.length === 0) return;
      blocks.push(
        <ul key={`ul-${blocks.length}`} className="my-2 ml-5 list-disc space-y-1 text-gray-700">
          {list.map((item, index) => (
            <li key={index}>{renderInline(item)}</li>
          ))}
        </ul>,
      );
      list = [];
    };

    lines.forEach((rawLine, index) => {
      const line = rawLine.trimEnd();
      if (line.trim() === '') {
        flushList();
        return;
      }
      const quote = line.match(/^>\s?(.*)$/);
      const item = line.match(/^[-•]\s+(.*)$/);
      if (quote) {
        flushList();
        blocks.push(
          <blockquote
            key={`q-${index}`}
            className="my-2 border-l-4 border-primary-200 bg-primary-50/60 px-3 py-1.5 text-gray-700"
          >
            {renderInline(quote[1])}
          </blockquote>,
        );
      } else if (item) {
        list.push(item[1]);
      } else {
        flushList();
        blocks.push(
          <p key={`p-${index}`} className="my-1.5 leading-relaxed">
            {renderInline(line)}
          </p>,
        );
      }
    });
    flushList();
    return blocks;
  }, [text]);

  return <div className={className}>{nodes}</div>;
}
