'use client';

import Link from 'next/link';
import { useState } from 'react';
import { imageExamples } from '@/lib/image-examples';

export default function ExampleShowcase() {
  const [index, setIndex] = useState(0);
  const example = imageExamples[index];

  return (
    <div className="relative min-w-0">
      <Link href={`/image?example=${example.id}`} className="group relative block overflow-hidden rounded-2xl bg-blue-50 shadow-sm">
        {/* Local vector illustrations, not generated user content. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`/examples/${example.id}.svg`} alt={`${example.title}风格示意`} width={640} height={440}
          className="w-full motion-safe:transition-transform motion-safe:duration-500 group-hover:scale-[1.025]" />
        <div className="absolute inset-x-0 bottom-0 flex flex-wrap items-end justify-between gap-2 bg-gradient-to-t from-slate-950/75 to-transparent p-4 pt-14 text-white sm:p-5 sm:pt-16">
          <div>
            <span className="text-xs text-white/85">风格示意 · {example.ratio}</span>
            <p className="mt-0.5 text-xl font-semibold">{example.title}</p>
          </div>
          <span className="rounded-xl bg-white px-3 py-2.5 text-sm font-medium text-blue-700">用这条提示词 →</span>
        </div>
      </Link>
      <div role="group" aria-label="切换创作示例" className="mt-3 grid grid-cols-3 gap-1 rounded-xl bg-gray-100 p-1">
        {imageExamples.map(({ id, title }, i) => (
          <button key={id} type="button" aria-pressed={index === i} onClick={() => setIndex(i)}
            className="min-h-10 rounded-lg text-sm font-medium text-gray-600 hover:text-blue-700 aria-pressed:bg-white aria-pressed:text-blue-700 aria-pressed:shadow-sm">
            {title}
          </button>
        ))}
      </div>
    </div>
  );
}
