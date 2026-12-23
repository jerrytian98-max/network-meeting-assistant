const paths = {
  wave: 'M3 10v4m4.5-8v12M12 3v18m4.5-14v10M21 10v4',
  history: 'M3 5v5h5M3.3 10A9 9 0 1 1 5 18m7-11v5l3.5 2',
  settings: 'M4 7h3m5 0h8M4 17h8m5 0h3M12 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Zm5 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Z',
  screen: 'M3 9V5q0-2 2-2h4m6 0h4q2 0 2 2v4M3 15v4q0 2 2 2h4m6 0h4q2 0 2-2v-4M7 9h10M7 13h7M7 17h4',
  web: 'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0ZM2.5 12h19M12 2.5q-8 9.5 0 19 8-9.5 0-19Z',
  check: 'M21 11v1a9 9 0 1 1-5.5-8.3M8 11.5l4 4 9-10',
  close: 'M6 6l12 12M6 18 18 6',
  send: 'M12 19V5M5 12l7-7 7 7',
  play: 'M7 4.8q0-1.5 1.4-.7l11 7.1q1.1.8 0 1.6l-11 7.1Q7 20.7 7 19.2Z',
  stop: 'M6 5h12q1 0 1 1v12q0 1-1 1H6q-1 0-1-1V6q0-1 1-1Z',
  pause: 'M8 5v14M16 5v14',
  float: 'M10 19H5a2 2 0 0 1-2-2V6q0-2 2-2h14q2 0 2 2v3M13 12h7q1 0 1 1v5q0 1-1 1h-7q-1 0-1-1v-5q0-1 1-1Z',
  spark: 'M10 4c1.4 6.5 2.2 7.4 8 9-5.8 1.5-6.6 2.3-8 9-1.4-6.7-2.2-7.5-8-9 5.8-1.6 6.6-2.5 8-9Zm9-2v6m-3-3h6',
  mic: 'M9 6a3 3 0 1 1 6 0v6a3 3 0 0 1-6 0ZM5 11a7 7 0 0 0 14 0M12 18v3M9 21h6',
  folder: 'M2 7q0-2 2-2h5l3 3h8q2 0 2 2v7q0 2-2 2H4q-2 0-2-2ZM2 10h20',
  chevron: 'm7 10 5 5 5-5',
  minimize: 'M4 12h16',
  maximize: 'M5 5h14v14H5z',
}

export function Icon({ name }: { name: keyof typeof paths }) {
  return <svg className="ui-icon" viewBox="0 0 24 24" fill={name === 'play' || name === 'stop' ? 'currentColor' : 'none'}
    stroke="currentColor" strokeWidth={name === 'pause' ? 3 : 1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={paths[name]} />
  </svg>
}

export function MeetingWave() {
  return <svg className="meeting-wave" viewBox="0 0 520 240" preserveAspectRatio="none" aria-hidden="true">
    <defs>
      <linearGradient id="ribbon">
        <stop stopColor="#0ac9a6" stopOpacity="0" />
        <stop offset=".28" stopColor="#20c6b7" />
        <stop offset=".63" stopColor="#07889e" />
        <stop offset="1" stopColor="#589fea" />
      </linearGradient>
    </defs>
    <g fill="none" stroke="url(#ribbon)" strokeWidth="1.4">
      {Array.from({ length: 30 }, (_, i) =>
        <path key={i} opacity={.32 + i / 95} d={`M0 ${150 + i * 2} C120 ${170 - i * 2} 130 ${20 + i * 5} 250 ${119 + i * 2} S430 ${-55 + i * 3} 550 ${100 - i * 2}`} />)}
    </g>
  </svg>
}

export function EmptyState({ type }: { type: 'transcript' | 'history' }) {
  const copy = {
    transcript: ['等待语音输入', '启动助手后，发言会实时显示在这里。'],
    history: ['暂无会议', '结束会议后，可以在这里回听录音、查看转录和纪要。'],
  }[type]
  return <div className={`empty-state empty-${type}`}>
    {type === 'transcript'
      ? <svg className="wave-illustration" viewBox="0 0 156 72" aria-hidden="true">
          <defs><linearGradient id="quiet-wave"><stop stopColor="#42c7b3"/><stop offset=".55" stopColor="#139eac"/><stop offset="1" stopColor="#68adf1"/></linearGradient></defs>
          <g stroke="url(#quiet-wave)" strokeWidth="4.5" strokeLinecap="round">
            <path d="M6 36h.1m8-2v4m8-10v16m8-22v28m8-19v10m8-17v24m8-34v44m8-36v28m8-22v16m8-36v56m8-44v32m8-23v14m8-21v28m8-32v36m8-27v18m8-12v6m8-8v10m8-7v4m8-2h.1"/>
          </g>
        </svg>
      : <span className="empty-art" aria-hidden="true"><Icon name="history" /></span>}
    <strong>{copy[0]}</strong>
    <p>{copy[1]}</p>
  </div>
}
