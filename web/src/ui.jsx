import React, { useEffect, useRef } from 'react';

const paths = {
  diary: 'M5 4h11a3 3 0 0 1 3 3v13H7a2 2 0 0 1-2-2Zm0 13h14M9 8h6m-6 4h4',
  plan: 'M4 7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Zm4-4v4m8-4v4M4 10h16m-12 4h2m4 0h2m-8 3h2',
  gym: 'M3 10v4m3-7v10m12-10v10m3-7v4M6 12h12',
  glucose: 'M12 3c-3 4-6 7-6 10a6 6 0 0 0 12 0c0-3-3-6-6-10Zm-3 11a3 3 0 0 0 3 3',
  settings: 'M4 7h16M4 12h16M4 17h16M8 5v4m8 1v4m-6 1v4',
  plus: 'M12 5v14M5 12h14',
  left: 'm14 6-6 6 6 6',
  right: 'm10 6 6 6-6 6',
  close: 'm6 6 12 12M18 6 6 18',
  edit: 'm14 6 4 4m-2-6a2.8 2.8 0 0 1 4 4L9 19l-5 1 1-5Z',
  meal: 'M5 4v5c0 2 1.5 3 3 3s3-1 3-3V4M8 4v16m11-16c-3 2-4 5-4 8h4m0-8v16',
  note: 'M5 4h14v12l-4 4H5Zm9 16v-5h5M8 8h8m-8 4h5',
  lock: 'M6 11h12a1 1 0 0 1 1 1v6a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-6a1 1 0 0 1 1-1Zm2 0V8a4 4 0 1 1 8 0v3',
  download: 'M12 3v12m-4-4 4 4 4-4M5 17v3h14v-3',
  undo: 'M9 5 4 10l5 5m-5-5h10a6 6 0 0 1 6 6v3',
  clock: 'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18Zm0 4v5l3 2',
  search: 'M10.5 5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11Zm4 9.5 4.5 4.5',
  camera: 'M4 7h4l1.5-2h5L16 7h4a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1Zm8 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
  photo: 'M5 5h14a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Zm-1 11 5-5 4 4 2-2 5 5M16 8h.1',
};

export function Icon({ name, size = 22 }) {
  return <svg className="glyph" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}

export function Sheet({ title, close, children, t }) {
  const dialog = useRef(null);
  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => { if (element.open) element.close(); };
  }, []);
  return <dialog className="sheet" ref={dialog} aria-label={title} onClose={close}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <div className="sheet-surface">
      <header className="sheet-header between"><h2>{title}</h2>
        <button className="icon" aria-label={t('cancel')} onClick={close}><Icon name="close" /></button>
      </header>
      {children}
    </div>
  </dialog>;
}
