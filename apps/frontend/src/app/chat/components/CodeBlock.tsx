'use client';

import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import Prism from 'prismjs';
import 'prismjs/components/prism-bash';
import 'prismjs/components/prism-c';
import 'prismjs/components/prism-cpp';
import 'prismjs/components/prism-csharp';
import 'prismjs/components/prism-go';
import 'prismjs/components/prism-java';
import 'prismjs/components/prism-json';
import 'prismjs/components/prism-jsx';
import 'prismjs/components/prism-python';
import 'prismjs/components/prism-rust';
import 'prismjs/components/prism-sql';
import 'prismjs/components/prism-typescript';
import 'prismjs/components/prism-tsx';
import 'prismjs/components/prism-yaml';
import UiIcon from '@/components/UiIcon';

const aliases = new Map(Object.entries({
  js: 'javascript', ts: 'typescript', py: 'python', sh: 'bash', shell: 'bash',
  'c++': 'cpp', 'c#': 'csharp', cs: 'csharp', rs: 'rust', yml: 'yaml',
}));

function renderTokens(tokens: Prism.TokenStream): ReactNode {
  if (typeof tokens === 'string') return tokens;
  const parts = Array.isArray(tokens) ? tokens : [tokens];
  return parts.map((token, i) => typeof token === 'string' ? token : (
    <span key={i} className={`token ${token.type}`}>{renderTokens(token.content)}</span>
  ));
}

const Source = memo(function Source({ language, source }: { language: string; source: string }) {
  const key = aliases.get(language) ?? language;
  const grammar = Object.hasOwn(Prism.languages, key) && Prism.languages[key];
  // Bound tokenization work while streaming; never inject markup from model output.
  if (!grammar || typeof grammar !== 'object' || source.length > 32000) return <>{source}</>;
  try {
    return <>{renderTokens(Prism.tokenize(source, grammar))}</>;
  } catch {
    return <>{source}</>;
  }
});

export default memo(function CodeBlock({ language, source }: { language: string; source: string }) {
  const [feedback, setFeedback] = useState('');
  const code = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(''), 2000);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(source);
      setFeedback('已复制');
    } catch {
      if (code.current) window.getSelection()?.selectAllChildren(code.current);
      setFeedback('请手动复制');
    }
  }

  return (
    <div className="chat-code overflow-hidden rounded-xl bg-slate-900 text-slate-100">
      <div className="flex items-center gap-2 border-b border-white/10 bg-slate-800 px-3 text-xs text-slate-300">
        <UiIcon name="code" className="h-4 w-4 shrink-0" />
        <span className="truncate font-mono">{language || '纯文本'}</span>
        <button type="button" onClick={copy} aria-label="复制代码" className="ml-auto flex h-9 shrink-0 items-center gap-1 rounded px-1 hover:text-white focus-visible:ring-2 focus-visible:ring-inset">
          <UiIcon name={feedback === '已复制' ? 'check' : 'copy'} className="h-4 w-4" />
          <span aria-live="polite">{feedback || '复制'}</span>
        </button>
      </div>
      <pre><code ref={code}><Source language={language.toLowerCase()} source={source} /></code></pre>
    </div>
  );
});
