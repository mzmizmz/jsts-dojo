import { useEffect } from 'react';

export default function App() {
  useEffect(() => {
    import('./legacy.js');
  }, []);

  return (
    <>
      <header className="topbar">
        <div className="topbar-in" id="topbar" />
      </header>
      <main className="app" id="app" />
      <nav className="tabbar" aria-label="メイン">
        <div className="tabbar-in">
          <button className="tab" id="tab-course" type="button" aria-current="page">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 5h6a2 2 0 0 1 2 2v12a2 2 0 0 0-2-2H4z" />
              <path d="M20 5h-6a2 2 0 0 0-2 2v12a2 2 0 0 1 2-2h6z" />
            </svg>
            コース
          </button>
          <button className="tab" id="tab-play" type="button" aria-current="false">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M8 7l-5 5 5 5" />
              <path d="M16 7l5 5-5 5" />
              <path d="M13.5 5l-3 14" />
            </svg>
            練習場
          </button>
        </div>
      </nav>
    </>
  );
}
