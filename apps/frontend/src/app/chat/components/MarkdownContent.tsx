'use client';

import { memo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import CodeBlock from './CodeBlock';
import rehypeSanitize from 'rehype-sanitize';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';

interface MarkdownContentProps {
  content: string;
}

const components: Components = {
  pre({ node, children }) {
    const code = node?.children[0];
    if (code?.type !== 'element' || code.tagName !== 'code') return <pre>{children}</pre>;
    const language = String(code.properties.className ?? '').match(/language-([^\s,]+)/)?.[1] ?? '';
    const text = code.children.map((child) => child.type === 'text' ? child.value : '').join('');
    return <CodeBlock language={language} source={text.replace(/\n$/, '')} />;
  },
};

/**
 * 已发送消息的 Markdown 展示层。
 *
 * 输入框不使用这个组件；消息仍以原始 Markdown 文本提交并保存，
 * 这里只负责在聊天记录中安全地渲染已经发送的内容。
 */
export default memo(function MarkdownContent({ content }: MarkdownContentProps) {
  return (
    <div className="chat-markdown text-sm leading-relaxed">
      <ReactMarkdown
        components={components}
        remarkPlugins={[remarkGfm, remarkBreaks]}
        rehypePlugins={[rehypeSanitize]}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
});
