import React from 'react';

// Draw a school week as a stack of engraved glass plates in oblique projection.
// Keeping the lettering in SVG makes the labels crisp at every screen size.
const lessons = [
  [0, 0, 'Matemática', '8º A', 0], [1, 0, 'Português', '9º B', 1], [3, 0, 'História', '7º A', 2],
  [4, 0, 'Biologia', '9º A', 0], [0, 1, 'Geografia', '7º B', 2], [2, 1, 'Física', '9º B', 0],
  [3, 1, 'Inglês', '8º B', 3], [4, 1, 'Ciências', '7º B', 1], [1, 2, 'Artes', '7º A', 3],
  [2, 2, 'Português', '8º B', 1], [4, 2, 'História', '8º A', 2], [0, 3, 'Ciências', '9º A', 1],
  [2, 3, 'Inglês', '8º A', 3], [3, 3, 'Geografia', '7º B', 2],
] as const;
const inks = ['#7fb6ff', '#66edeb', '#bad0ff', '#a8a5ff'];
const fills = ['#184baa', '#104e66', '#283d70', '#363980'];

export default function ScheduleArtwork() {
  return <svg className="ha-art" viewBox="0 0 640 370" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id="ha-glass" x1="0" x2="1" y1="0" y2="1">
        <stop stopColor="#284788"/><stop offset=".44" stopColor="#142956"/><stop offset="1" stopColor="#0d1737"/>
      </linearGradient>
      <linearGradient id="ha-edge"><stop stopColor="#406ece"/><stop offset=".44" stopColor="#5a83ff"/><stop offset=".82" stopColor="#43d5fa"/><stop offset="1" stopColor="#6381ff"/></linearGradient>
      <radialGradient id="ha-halo"><stop stopColor="#3658ff" stopOpacity=".44"/><stop offset="1" stopColor="#243bb4" stopOpacity="0"/></radialGradient>
      <linearGradient id="ha-selected" x2="1" y2="1"><stop stopColor="#66f3f5"/><stop offset="1" stopColor="#249fe6"/></linearGradient>
      <linearGradient id="ha-callout" x2="1" y2="1"><stop stopColor="#273f72"/><stop offset="1" stopColor="#132440"/></linearGradient>
      <filter id="ha-blur"><feGaussianBlur stdDeviation="3"/></filter>
    </defs>
    <ellipse cx="327" cy="205" rx="310" ry="161" fill="url(#ha-halo)"/>
    {[[61,74],[530,53],[574,288],[125,328]].map(([x,y]) => <path key={x} d={`M${x-4} ${y}h8m-4 -4v8`} stroke="#6989c9" opacity=".52"/>)}
    <g transform="matrix(.96 -.202 .44 .81 23 125)" fontFamily="Arial, sans-serif">
      <rect x="-7" y="13" width="520" height="246" rx="12" transform="translate(0 26)" fill="#111f45" fillOpacity=".75" stroke="#3965a6" strokeDasharray="4 5"/>
      <rect width="510" height="243" rx="10" transform="translate(0 19)" fill="#142650" stroke="#2f5493"/>
      <rect width="510" height="243" rx="10" transform="translate(0 11)" fill="#17336b" stroke="#4c75bb"/>
      <rect width="510" height="243" rx="10" fill="url(#ha-glass)" stroke="url(#ha-edge)" strokeWidth="1.8"/>
      <path d="M1 43H509" stroke="#496ba6"/>
      <g transform="translate(16 14)" fill="none" stroke="#87c6ff" strokeWidth="1.8"><rect width="16" height="15" rx="3"/><path d="M0 5h16M4 -2v4m8 -4v4"/></g>
      <text x="43" y="27" fontSize="13" fontWeight="bold" fill="#e1edff">Grade semanal</text>
      <text x="493" y="27" textAnchor="end" fontSize="9" letterSpacing="2" fill="#91abcf">TURNO DA MANHÃ</text>
      {['SEG','TER','QUA','QUI','SEX'].map((day, i) => <text key={day} x={92+i*89} y="61" fill="#a5bbde" fontSize="9" letterSpacing="1.6" textAnchor="middle">{day}</text>)}
      {['07:00','07:50','08:40','09:50'].map((time, i) => <g key={time}><path d={`M12 ${69+i*41}H498`} stroke="#536991" opacity=".53"/><text x="13" y={92+i*41} fill="#98afd0" fontSize="9">{time}</text></g>)}
      {Array.from({length:6}, (_, i) => <path key={i} d={`M${49+i*89} 66V231`} stroke="#455b8a" strokeOpacity=".78"/>)}
      {lessons.map(([col,row,name,room,tone]) => <g key={`${col}-${row}`} transform={`translate(${53+col*89} ${73+row*41})`}>
        <rect width="81" height="33" rx="4" fill={fills[tone]} stroke={inks[tone]} strokeOpacity=".47"/>
        <rect x="1.5" y="4" width="2.5" height="25" rx="1" fill={inks[tone]}/>
        <text x="9" y="14" fontSize="10" fontWeight="bold" fill="#f3f7ff">{name}</text>
        <text x="9" y="26" fill={inks[tone]} fontSize="8.5">{room}</text>
      </g>)}
      <g transform="translate(141 111)">
        <rect x="4" y="7" width="84" height="34" rx="4" fill="#04122c" opacity=".8"/>
        <path d="M0 0v34l5 4h79v-34" fill="#1d89bf" stroke="#59c6df"/>
        <rect width="84" height="34" rx="4" fill="url(#ha-selected)" stroke="#aeffff"/>
        <text x="9" y="15" fontSize="10.5" fontWeight="bold" fill="#082847">Matemática</text>
        <text x="9" y="27" fontSize="8.5" fill="#0d425e">8º B</text>
      </g>
      <path d="M14 242H493" stroke="url(#ha-edge)" strokeWidth="4" filter="url(#ha-blur)" opacity=".8"/>
    </g>
    <path d="M232 66v26l17 14v71" fill="none" stroke="#90eaff" strokeWidth="1.25" strokeDasharray="3 4" opacity=".8"/>
    <circle cx="249" cy="177" r="4" fill="#c6fcff" stroke="#35b8e3" strokeWidth="2"/>
    <g transform="translate(137 28) rotate(-5 85 23)" fontFamily="Arial, sans-serif">
      <rect x="3" y="5" width="157" height="43" rx="8" fill="#040b24" opacity=".45"/>
      <rect width="157" height="43" rx="8" fill="url(#ha-callout)" stroke="#648ebc"/>
      <rect x="9" y="8" width="27" height="27" rx="6" fill="#214b68" stroke="#428194"/>
      <g transform="translate(15 14)" fill="none" stroke="#8ef4ec" strokeWidth="1.5"><rect x="1" y="2" width="13" height="12" rx="2"/><path d="M1 6h13M4 0v4m7-4v4M5 10l2 2 4-4"/></g>
      <text x="45" y="18" fontSize="11" fill="#eaf4ff" fontWeight="bold">Matemática · 8º B</text>
      <text x="45" y="31" fontSize="9" fill="#a2c6e7">Terça-feira, 07:50</text>
    </g>
  </svg>;
}
