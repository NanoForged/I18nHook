import type React from 'react';
declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'mdui-button': React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & {
        variant?: string; disabled?: boolean; loading?: boolean; 'end-icon'?: string; type?: string;
      };
      'mdui-linear-progress': React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & { value?: number; max?: number };
      'mdui-tooltip': React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & { content: string };
    }
  }
}
