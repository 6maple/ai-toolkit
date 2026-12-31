import { Copy, FileCode2, PlusCircle, Zap } from 'lucide-react';
import type { ActionType } from '@/lib/types';

export const ACTION_META: Record<
  ActionType,
  {
    label: string;
    shortLabel: string;
    description: string;
  }
> = {
  copy: {
    label: '复制',
    shortLabel: '复制',
    description: '点击后将文本复制到剪贴板，不改动输入框。',
  },
  append: {
    label: '追加',
    shortLabel: '追加',
    description: '点击后将文本追加到输入框末尾（保留已有芯片）。',
  },
  template: {
    label: '模板替换',
    shortLabel: '模板',
    description: '用 {{input}} 包裹输入框当前内容并替换（空输入时去掉占位符）。',
  },
  'pre-send': {
    label: '发送前开关',
    shortLabel: '发前自动',
    description:
      '点击切换开/关；开启时在点击发送或按 Enter 前自动改写输入框（无 {{input}} 默认加在最前）。',
  },
};

export function ActionIcon({
  type,
  className = 'size-3.5',
}: {
  type: ActionType;
  className?: string;
}) {
  switch (type) {
    case 'copy':
      return <Copy className={className} />;
    case 'append':
      return <PlusCircle className={className} />;
    case 'template':
      return <FileCode2 className={className} />;
    case 'pre-send':
      return <Zap className={className} />;
  }
}
