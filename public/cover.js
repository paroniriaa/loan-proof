// The cover depicts the submitted figure. It is a link to the underlying excerpt,
// not a computed balance or a preview of either answer.
// Use t for the labels and place the formatted amount inside the clipped lens.
// The sample action opens M01 by default when the button supplies no document ID.
export function cover(t, amount) {
  return `<button class="cover" id="cover-source" data-action="sample" aria-haspopup="dialog" aria-label="${t('打开 M01 送审稿原文', 'Open source M01, the submission')}">
  <svg viewBox="0 0 580 435" fill="none" aria-hidden="true">
  <defs>
    <pattern id="dots" width="16" height="16" patternUnits="userSpaceOnUse">
      <circle cx="2" cy="2" r="1" fill="#8e9f93" opacity=".55"/>
    </pattern>
    <radialGradient id="fade"><stop offset=".48" stop-color="white"/><stop offset="1" stop-color="white" stop-opacity="0"/></radialGradient>
    <mask id="grid"><rect width="580" height="435" fill="url(#fade)"/></mask>
    <filter id="paperShadow" x="-40%" y="-40%" width="190%" height="210%">
      <feDropShadow dx="3" dy="10" stdDeviation="10" flood-color="#193239" flood-opacity=".14"/>
      <feDropShadow dx="0" dy="1" stdDeviation="1" flood-color="#193239" flood-opacity=".08"/>
    </filter>
    <linearGradient id="paper" x2=".8" y2="1"><stop stop-color="#fffffe"/><stop offset="1" stop-color="#faf9f5"/></linearGradient>
    <linearGradient id="glass" x2="1" y2="1">
      <stop stop-color="#eafffc" stop-opacity=".94"/><stop offset=".52" stop-color="white" stop-opacity=".94"/>
      <stop offset="1" stop-color="#cee1dd" stop-opacity=".92"/>
    </linearGradient>
    <linearGradient id="steel" x2="1" y2="0"><stop stop-color="#11272d"/><stop offset=".35" stop-color="#375359"/><stop offset=".74" stop-color="#1c373c"/><stop offset="1" stop-color="#0c2229"/></linearGradient>
    <linearGradient id="bronze" x2="1" y2="1"><stop stop-color="#fcad6f"/><stop offset=".5" stop-color="#cd521d"/><stop offset="1" stop-color="#a03b0c"/></linearGradient>
    <clipPath id="lens"><circle r="75"/></clipPath>
    <g id="plus" stroke="#778e88"><path d="M-5 0H5M0-5V5"/></g>
    <g id="tick"><rect width="14" height="14" rx="3" fill="#006959"/><path d="m3.5 7 2.5 2.5 4.5-5" stroke="white" stroke-width="1.8"/></g>
  </defs>
  <rect width="580" height="435" fill="url(#dots)" mask="url(#grid)"/>
  <g stroke="#98a9a1" stroke-dasharray="3 5" opacity=".76">
    <path d="M24 67h523M22 358h517M69 27v376M513 21v371"/>
    <circle cx="295" cy="210" r="202"/>
  </g>
  <use href="#plus" x="69" y="67"/><use href="#plus" x="513" y="67"/><use href="#plus" x="69" y="358"/><use href="#plus" x="513" y="358"/>
  <g transform="rotate(11 325 214)" filter="url(#paperShadow)">
    <rect x="174" y="47" width="283" height="318" rx="6" fill="#d5e2dd" stroke="#78928a"/>
    <path d="M192 81h245m-245 8h245m-245 31h245m-245 21h245m-245 21h245m-245 21h245m-245 21h245m-245 21h245m-245 21h245m-245 21h245M411 89v178m-60-178v178m-159 0V89h245v178" stroke="#92a9a0"/>
    <text x="435" y="72" fill="#40605b" text-anchor="end" font-size="12" letter-spacing="1.4">M02</text>
    <path d="M363 107h36m-36 23h36m-36 22h36M210 64h50" stroke="#78938b" stroke-width="4"/>
    <use href="#tick" x="417" y="99"/><use href="#tick" x="417" y="124"/><use href="#tick" x="417" y="145"/>
  </g>
  <g class="sheet" transform="rotate(-8 265 210)">
    <g filter="url(#paperShadow)"><rect x="119" y="43" width="281" height="339" rx="7" fill="url(#paper)" stroke="#91a59e"/></g>
    <path d="M141 105H378" stroke="#385157" stroke-width="1.4"/>
    <g stroke="#203d42" stroke-width="2.2" stroke-linejoin="round">
      <path d="M141 79l15-9 15 9zm0 14h30m-26-11v8m7-8v8m8-8v8m7-8v8"/>
    </g>
    <text x="181" y="88" font-size="16" font-weight="700" fill="#193239">${t('项目融资送审稿', 'Loan submission')}</text>
    <text x="376" y="88" text-anchor="end" fill="#6f8580" font-size="13">M01</text>
    <text x="142" y="137" font-size="12" fill="#5c716e" letter-spacing=".9">${t('未偿本金', 'PRINCIPAL')}　 /　 2026.06.30</text>
    <text x="141" y="173" font-size="25" font-weight="700" fill="#183239">¥ CNY</text><path d="M230 165h118" stroke="#98aaa7" stroke-width="4"/>
    <path d="M143 190h230" stroke="#d4602f" stroke-width="2"/>
    <g stroke="#c5cfca" stroke-width="1">
      <path d="M142 216h236v94H142zm0 21h236m-236 24h236m-236 25h236M228 216v94m83-94v94"/>
    </g>
    <path d="M151 226h45m-45 23h61m-61 24h40m-40 24h55m35-71h40m-40 23h54m-54 24h52m-52 24h47M142 333h124m-124 12h70" stroke="#97ada8" stroke-width="4"/>
    <g transform="translate(333 322) rotate(-9)" stroke="#cc5825" opacity=".72"><circle r="34" stroke-width="2"/><circle r="28"/><path d="M-18 11h36M-18-11h36"/><text text-anchor="middle" y="5" font-size="13" fill="#cc5825" stroke="none" letter-spacing="1">DEMO</text></g>
  </g>
  <g class="loupe" transform="translate(342 196)" filter="url(#paperShadow)">
    <g transform="rotate(-40)">
      <rect x="-12" y="82" width="24" height="42" fill="url(#steel)"/>
      <rect x="-17" y="106" width="34" height="139" rx="15" fill="url(#steel)" stroke="#102830"/>
      <rect x="-17" y="108" width="34" height="18" rx="4" fill="url(#bronze)"/>
      <path d="M-15 130h30M-12 235h24" stroke="#748582"/><path d="M-8 136v86" stroke="#5c757b" stroke-width="2"/>
    </g>
    <circle r="90" fill="#142d33"/><circle r="87" stroke="#486165" stroke-width="4"/>
    <circle r="78" fill="url(#glass)" stroke="url(#bronze)" stroke-width="4"/>
    <g clip-path="url(#lens)">
      <g transform="rotate(-8)">
        <path d="M-85-47H85m-170 96H85" stroke="#c2d2cc" stroke-width="2"/>
        <rect x="-82" y="-23" width="171" height="48" fill="#ffdbc3"/>
        <text text-anchor="middle" y="11" font-size="24" font-weight="700" letter-spacing="-1" fill="#1c383e">${amount}</text>
        <path d="M-80 26H81" stroke="#c74516" stroke-width="2"/>
      </g>
      <path d="M-80 43 19-75h19L-76 62z" fill="white" opacity=".2"/>
    </g>
    <path d="M-68-17A70 70 0 0 1-19-68" stroke="white" stroke-width="6" stroke-linecap="round"/>
    <path d="M-103-31v-13h13m189-1h13v13m-215 65v13h13m189 0h13V33" stroke="#cc4c17" stroke-width="2.4"/>
  </g>
  </svg></button>`;
}
