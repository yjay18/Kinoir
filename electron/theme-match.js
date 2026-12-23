const { parentPort, workerData } = require('node:worker_threads');

function repeatedSection(a,b,HZ) {
  const n=a.energy.length, m=b.energy.length;
  const block=4*HZ, minimum=5*block;
  let best=0, result=null;
  for (let shift=minimum-n;shift<=m-minimum;shift++) {
    const last=Math.min(n,m-shift);
    let span=0;
    for (let i=Math.max(0,-shift);i+block<=last;i+=block) {
      let hits=0, active=0;
      for (let j=i;j<i+block;j+=7) {
        const k=j+shift;
        if (a.energy[j]<56 || b.energy[k]<56) continue;
        if (Math.abs(a.change[j]-b.change[k])<3 && Math.abs(a.tilt[j]-b.tilt[k])<2) {
          hits++;
          if (Math.abs(a.change[j])>2) active++;
        }
      }
      span = hits>=17 && active>=4 ? span+block : 0;
      if (span>=minimum && span>best) {
        best=span;
        result={start:(i+block-span)/HZ,end:(i+block)/HZ};
      }
    }
  }
  return result;
}

parentPort.postMessage(repeatedSection(...workerData.theme));
