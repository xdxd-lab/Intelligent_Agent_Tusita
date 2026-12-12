import { useId } from "react";

/** Shared, resolution-independent portraits. Each instance owns its paint servers. */
export function Face({ id, size = 48, awake = false }: {id: string; size?: number; awake?: boolean}) {
  const k = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const milo = id === "milo";
  const light = milo ? "#fff2aa" : "#f8efff";
  const shell = milo ? "#ffb642" : "#b8a4ff";
  const shade = milo ? "#ea662c" : "#7564df";
  const ink = "#22243b";
  return (
    <svg className="face" width={size} height={size} viewBox="0 0 112 112" aria-hidden="true" fill="none">
      <defs>
        <radialGradient id={k+"shell"} cx=".33" cy=".1" r=".9">
          <stop stopColor={light}/><stop offset=".63" stopColor={shell}/><stop offset="1" stopColor={shade}/>
        </radialGradient>
        <linearGradient id={k+"glass"} x1="0" y1="0" x2="1" y2="1">
          <stop stopColor="#535771"/><stop offset=".42" stopColor="#272940"/><stop offset="1" stopColor="#111429"/>
        </linearGradient>
      </defs>
      <g stroke={ink} strokeWidth="3.8" strokeLinecap="round" strokeLinejoin="round">
        {milo ? <>
          <path d="M53 34 48 15" strokeWidth="5"/>
          <circle cx="47" cy="13" r="7.6" fill="#ff7b3f"/>
          <circle cx="44.8" cy="10.4" r="2.3" fill="#fffaae" stroke="none"/>
          <path d="M32 37Q18 24 11 44L4 66Q2 78 18 81L31 68M80 37Q94 24 101 44L108 66Q110 78 94 81L81 68" fill={shade}/>
          <path d="M12 56 16 44M97 48 96 44" stroke="#ffd880" strokeWidth="3"/>
        </> : <>
          <path d="M16 51 13 16Q13 6 23 11L52 31H60L89 11Q99 6 99 16L96 51" fill={shell}/>
          <path d="M24 40 21 21 39 34M88 40 91 21 73 34" stroke="#7959b4" strokeWidth="2.6" fill="#ffaace"/>
        </>}
        <rect x="13" y="27" width="86" height="70" rx="29" fill={'url(#'+k+'shell)'}/>
        <path d="M23 46Q29 34 44 34H55M65 34H68" opacity=".88" stroke="#fff" strokeWidth="4"/>
        <rect x="21" y="42" width="70" height="46" rx="20" fill={ink} stroke="none" opacity=".3"/>
        <rect x="22" y="41" width="68" height="44" rx="20" fill={'url(#'+k+'glass)'} strokeWidth="3"/>
        <path d="M29 56Q34 46 44 47H55" stroke="#a3abc2" opacity=".42" strokeWidth="2.6"/>
        <path d="M34 72h5M73 72h5" stroke="#ff92a8" strokeWidth="4"/>
        <g className={awake ? "awake" : ""} stroke={milo ? "#fff3af" : "#e0d4ff"} strokeWidth="6.5">
          <path d={milo ? "M41 56v9m30-9v9" : "M35 63q5-12 11 0m20 0q6-12 11 0"}/>
        </g>
        <path d={milo ? "M50 68q6 8 12 0" : "M49 69q3 5 7 0 4 5 7 0"} stroke="#fff" strokeWidth="3"/>
        {!milo && <path d="M51 31l5 6 5-6" stroke="#755ed3" strokeWidth="2.8"/>}
      </g>
    </svg>
  );
}

function Spark({x,y,r,color="#ffdd7c"}:{x:number;y:number;r:number;color?:string}) {
  return <path transform={'translate('+x+' '+y+') scale('+r/10+')'} fill={color}
    d="M0-12Q1-1 9 0Q1 1 0 12Q-1 1-9 0Q-1-1 0-12Z"/>;
}

function Pilot({milo,active}:{milo:boolean;active:boolean}) {
  return <g transform={milo?"translate(31 45) rotate(-10 58 70)":"translate(200 44) rotate(11 58 70)"}>
    <g stroke="#23253e" strokeWidth="3.6" strokeLinejoin="round">
      <rect x="24" y="85" width="69" height="59" rx="24" fill={milo?"#f69237":"#9072e4"}/>
      <path d="M38 130v-14q0-9 9-9h24q8 0 8 9v14" fill="#343550"/>
      <path d="M48 115h19" stroke={milo?"#ffdc6c":"#d7d0ff"} strokeWidth="4" strokeLinecap="round"/>
      <path d={milo?"M31 100Q11 96 5 125L25 131":"M86 100Q108 96 113 125L92 131"} fill={milo?"#ffba4b":"#b6a4ff"}/>
      <path d={milo?"M82 105q14 5 23-9l9 13q-11 18-28 16":"M32 105q-14 5-23-9l-9 13q11 18 28 16"} fill={milo?"#ffbf55":"#b4a2ff"}/>
      <g transform={milo?"translate(109 98)":"translate(5 98)"}>
        <circle r="13" fill={milo?"#ffb143":"#ac94ff"}/>
        <path d="M-7-4q3-5 8-4" stroke="#fff8d9" strokeLinecap="round" strokeWidth="3"/>
      </g>
    </g>
    <Face id={milo?"milo":"luna"} size={116} awake={active}/>
  </g>;
}

export function Scene({running=false, steps=0}:{running?:boolean; steps?:number}) {
  const k = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const color=(v:string)=>'url(#'+k+v+')';
  return <svg viewBox="0 0 348 174" className={'scene'+(running?' live':'')} aria-hidden="true">
    <defs>
      <linearGradient id={k+"sky"} x1=".15" y1="0" x2=".35" y2="1">
        <stop stopColor="#202349"/><stop offset=".52" stopColor="#494697"/><stop offset=".86" stopColor="#a48bdd"/><stop offset="1" stopColor="#ffc2a0"/>
      </linearGradient>
      <linearGradient id={k+"planet"} x1="0" y1="0" x2=".8" y2="1">
        <stop stopColor="#fff5c6"/><stop offset=".27" stopColor="#ffc36a"/><stop offset=".62" stopColor="#ff926a"/><stop offset="1" stopColor="#ac5d9c"/>
      </linearGradient>
      <linearGradient id={k+"world"} x1=".5" y1="0" x2=".5" y2="1">
        <stop stopColor="#ffedd1"/><stop offset=".02" stopColor="#ffc3c2"/><stop offset=".08" stopColor="#8c81ce"/><stop offset=".21" stopColor="#423c82"/>
      </linearGradient>
      <radialGradient id={k+"glow"}><stop stopColor="#ffe7b4" stopOpacity=".72"/><stop offset="1" stopColor="#f09dff" stopOpacity="0"/></radialGradient>
    </defs>
    <rect width="348" height="174" fill={color('sky')}/>
    <circle cx="169" cy="151" r="162" fill={color('glow')}/>
    {Array.from({length:62},(_,i)=><circle key={i} cx={(i*97+54)%348} cy={(i*i*19+41*i+31)%143} r={i%3*.36+.31} fill="#fef8ff" opacity={(i%7)*.09+.33}/>)}
    <g stroke="#eee7ff" opacity=".62" strokeLinecap="round">
      <path d="m111 15-21 12m198 38 42-24M8 86l10-6" strokeWidth="1.5"/>
      <path d="M241 14q-32 18-38 21M56 64l-20 11"/>
    </g>
    <g transform="translate(46 34) rotate(-22)">
      <ellipse rx="36" ry="8" stroke="#ffb7af" fill="none" strokeWidth="3"/>
      <circle r="19" fill={color('planet')}/>
      <path d="M-17-8q12 6 34 0M-18-3q16 5 36 1" fill="none" stroke="#ffe291" opacity=".63" strokeWidth="2.2"/>
      <path d="M-36 0a36 8 0 0 0 72 0" stroke="#fff0c6" fill="none" strokeWidth="3"/>
    </g>
    <path d="M-10 136Q49 65 165 58T363 91" fill="none" stroke="#ebe8ff" opacity=".31" strokeDasharray="3 5"/>
    <path d="M295 0 748 147" stroke="#fff" opacity=".15"/>
    <ellipse cx="183" cy="295" rx="320" ry="166" fill={color('world')}/>
    <path d="M0 148Q19 135 31 136L64 122 78 136 120 168 165 151 183 149 229 162 309 117 348 129V176H0Z" fill="#534986" opacity=".78"/>
    <path d="M0 159 27 148 69 156 128 167 185 155 225 173 315 141 348 149V176H0Z" fill="#363466"/>
    <Spark x={118} y={37} r={6}/><Spark x={315} y={31} r={9}/><Spark x={24} y={99} r={7}/>
    <Spark x={261} y={24} r={3} color="white"/><Spark x={328} y={103} r={5} color="white"/>
    <Pilot milo active={running && steps%2===0}/><Pilot milo={false} active={running&&steps%2===1}/>
    <g className="signal" transform="translate(174 39)">
      <g transform={steps%2===1&&running?'scale(-1 1)':undefined}>
        <path d="M-29 3Q-31-17-12-18H12Q31-17 29 3Q28 17 11 17H-4L-16 26-15 16Q-28 14-29 3" fill="#181c40" opacity=".35" transform="translate(0 3)"/>
        <path d="M-29 3Q-31-17-12-18H12Q31-17 29 3Q28 17 11 17H-4L-16 26-15 16Q-28 14-29 3" fill="#fff8e7" stroke="#282543" strokeWidth="2.5"/>
      </g>
      {[-11,0,11].map((x,i)=><circle key={x} cx={x} r={3.8} fill="#383455" className={'signal-dot n'+i}/>)}
    </g>
    <g key={steps} className={running?'packet':''}>
      <circle cx="174" cy="116" r="37" fill={color('glow')}/>
      <path d="m178 96-17 22 10 1-4 15 20-24-12 1Z" fill="#ffe06a" stroke="#fff7bd" strokeWidth="2.8" strokeLinejoin="round"/>
    </g>
    <Spark x={159} y={88} r={4} color="#fff"/><Spark x={189} y={130} r={5}/>
  </svg>
}

export function Orbit() {
  return <svg width="86" height="80" viewBox="0 0 86 80" fill="none" aria-hidden="true" className="orbit">
    <path d="M0 72Q66 65 77 0" stroke="currentColor" strokeDasharray="3 4" opacity=".5"/>
    <g transform="rotate(-24 48 40)" stroke="#343552" strokeWidth="2.1">
      <ellipse cx="48" cy="40" rx="33" ry="8.5" strokeWidth="3.2" stroke="#6862ab"/>
      <circle cx="48" cy="40" r="21" fill="#b3a1ff"/>
      <path d="M28 34Q48 42 68 34M29 30Q49 38 67 30" stroke="#e9ddff" strokeWidth="2.3" opacity=".75"/>
      <path d="M30 50Q59 60 68 37A21 21 0 0 1 30 50Z" stroke="none" fill="#8b74e6"/>
      <path d="M15 40a33 8.5 0 0 0 66 0" strokeWidth="6" strokeLinecap="round"/>
      <path d="M15 40a33 8.5 0 0 0 66 0" strokeWidth="2.8" stroke="#ffdd69" strokeLinecap="round"/>
    </g>
    <Spark x={16} y={21} r={6} color="#ffb13b"/><Spark x={70} y={65} r={5} color="#a793fa"/>
    <circle cx="29" cy="9" r="2.3" fill="#8274dd"/>
  </svg>
}
