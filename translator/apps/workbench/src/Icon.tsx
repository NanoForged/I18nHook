const paths = {
  folder: 'M3 6h6l2 2h10v11H3V6Zm0 5h18',
  search: 'm16 16 5 5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z',
  check: 'm5 12 4 4L19 6',
  chevron: 'm9 5 7 7-7 7',
  down: 'm5 9 7 7 7-7',
  original: 'M5 3h10l4 4v14H5V3Zm9 0v6h5',
  modified: 'm4 16-1 5 5-1L21 7l-4-4L4 16Zm10-10 4 4',
  complete: 'M20 11v9H4V4h11m-7 7 4 4L22 5',
  undo: 'M8 5 3 10l5 5M3 10h12a6 6 0 0 1 6 6v3',
  redo: 'm16 5 5 5-5 5m5-5H9a6 6 0 0 0-6 6v3',
  moon: 'M21 13a9 9 0 0 1-10-10 9 9 0 1 0 10 10Z',
  sun: 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  export: 'M12 16V2m-5 5 5-5 5 5M4 13v8h16v-8',
  import: 'M12 2v14m-5-5 5 5 5-5M4 13v8h16v-8',
  migrate: 'M4 5h10l-3-3m3 3-3 3M20 19H10l3 3m-3-3 3-3M5 9v6m14-6v6',
  next: 'M5 5v14l10-7L5 5Zm14 0v14',
  close: 'm5 5 14 14M19 5 5 19',
  code: 'm8 6-6 6 6 6m8-12 6 6-6 6m-3-15-2 18',
  help: 'M12 17v.1M9 8a3 3 0 1 1 4 3c-1 .4-1 1-1 2m10-1a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z',
  language: 'M2 4h12M8 2v2M4 4c0 6 3 9 9 12M12 4c0 6-3 9-9 12m11 5 4-12 4 12m-7-4h6',
  pack: 'm3 7 9-4 9 4v11l-9 4-9-4V7Zm0 0 9 4 9-4M12 11v11',
};
export type IconName = keyof typeof paths;
export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]}/></svg>;
}
