import React from 'react';

/** Two timetable columns joined by an offset lesson block form the H. */
export default function Brand({ className = '' }: { className?: string }) {
  return <span className={`horium-brand ${className}`}>
    <img src="/horium-mark.svg" width="38" height="38" alt="" />
    <span>Horium</span>
  </span>;
}
