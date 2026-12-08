import React from 'react';

/** An abstract stack of timetable sheets; the blocks are artwork, not account data. */
export function TimetableArt() {
  const cells = [
    [0, 0, 2, '#c5d5ff'], [2, 0, 1, '#728efa'], [4, 0, 1, '#bbecda'],
    [1, 1, 1, '#839efd'], [2, 1, 2, '#a4ebd6'], [0, 2, 1, '#8eabff'],
    [1, 2, 2, '#e1e9ff'], [4, 2, 1, '#91afff'], [2, 3, 1, '#8cafff'],
    [3, 3, 2, '#bed1ff'],
  ] as const;
  return (
    <svg aria-hidden="true" focusable="false" className="hd-art" viewBox="0 0 480 260" fill="none">
      <defs>
        <linearGradient id="hd-sheet" x2="1" y2="1" gradientUnits="objectBoundingBox">
          <stop stopColor="#7497ff"/><stop offset="1" stopColor="#344cc1"/>
        </linearGradient>
        <pattern id="hd-dots" width="13" height="13" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1" fill="#c6d9ff" opacity=".34"/></pattern>
      </defs>
      <path d="M66 141 285 53 478 150 259 241Z" fill="url(#hd-dots)"/>
      <g transform="matrix(.96,-.37,.78,.49,78,129)">
        {[74, 51, 28].map((y, i) => <g key={y} transform={`translate(${-y} ${y*1.22})`}>
          <rect width="254" height="163" rx="9" fill={['#203781','#2b4398','#3a55af'][i]} stroke="#98b9ff" strokeOpacity=".55" strokeWidth="1.5"/>
          <path d="M12 149H242" stroke="#97b1fa" strokeOpacity=".55"/>
        </g>)}
        <rect width="254" height="163" rx="9" fill="url(#hd-sheet)" stroke="#d1dcff" strokeWidth="2"/>
        <path d="M0 25H254" stroke="#b8cbff" strokeOpacity=".7"/>
        <g fill="#e1eaff"><circle cx="13" cy="13" r="2.7"/><circle cx="23" cy="13" r="2.7" opacity=".7"/><circle cx="33" cy="13" r="2.7" opacity=".45"/></g>
        <path d="M200 13h40" stroke="#cadbff" strokeWidth="3" strokeLinecap="round"/>
        {Array.from({length: 5}, (_, x) => Array.from({length: 4}, (_, y) => <rect key={`${x}-${y}`} x={11+x*47} y={34+y*30} width="44" height="26" rx="3" fill="#213fa6" opacity=".43"/>))}
        {cells.map(([x, y, w, fill]) => <g key={`${x}-${y}`}><rect x={11+x*47} y={34+y*30} width={47*w-3} height="26" rx="3" fill={fill}/>
          <path d={`M${18+x*47} ${43+y*30}h${w===2?31:16}m-${w===2?31:16} 6h${w===2?20:9}`} stroke="#3b5da9" opacity=".47" strokeWidth="2.5" strokeLinecap="round"/>
        </g>)}
      </g>
      <g stroke="#c6d9ff" opacity=".7"><path d="M83 64h10m-5-5v10M403 195h10m-5-5v10M393 30h6m-3-3v6"/></g>
    </svg>
  );
}
