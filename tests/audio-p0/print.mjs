// HTML remains standalone (no scripts or network). Use an identical, local
// typeface on the runner and check printed extents before publishing any PDF.
import { chromium } from 'playwright-core';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const dir = process.argv[2];
const b = await chromium.launch(process.env.CHROME_PATH ? { executablePath:process.env.CHROME_PATH } : { channel:'chrome' });
try {
  const p = await b.newPage({ viewport:{ width:796, height:1124 } });
  await p.emulateMedia({ media:'print' });
  await p.goto(pathToFileURL(resolve(dir, 'Index-v05.html')).href);
  const font = (name, file, weight) => {
    const base64 = readFileSync('/usr/share/fonts/truetype/dejavu/'+file+'.ttf').toString('base64');
    return `@font-face{font-family:${name};font-weight:${weight};src:url(data:font/ttf;base64,${base64})}`;
  };
  await p.addStyleTag({ content:font('DSK','DejaVuSans',400)+font('DSK','DejaVuSans-Bold',700)+font('DSKMono','DejaVuSansMono',400) });
  const layout = await p.evaluate(async () => {
    await Promise.all([document.fonts.load('13.5px DSK'), document.fonts.load('700 13.5px DSK'), document.fonts.load('12px DSKMono')]);
    await document.fonts.ready;
    if (/[{}]|\/home\/user\//.test(document.body.innerText)) throw new Error('Champ non formaté');
    return [...document.querySelectorAll('article')].map((a,i) => {
      const sel = query=>a.querySelector(query).getBoundingClientRect();
      return { page:i+1, space:Math.floor(sel('footer').top-sel('section').bottom), title:sel('h1').height,
        overflow:[...a.querySelectorAll('*')].filter(e=>e.clientWidth && e.scrollWidth>e.clientWidth+1).map(e=>[e.tagName, e.textContent.slice(0,30), e.scrollWidth-e.clientWidth]) };
    });
  });
  console.log('::notice title=Mise en page::'+JSON.stringify(layout));
  for (const [pageRanges, name] of [['1-2','01-APK-et-niveaux-v05'], ['3-7','02-Controle-Android-REC-v05']]) {
    await p.pdf({ path:resolve(dir,name+'.pdf'), printBackground:true, tagged:true, outline:true, preferCSSPageSize:true, pageRanges });
  }
  assert.ok(layout.length===7 && layout.every(x=>x.space>10 && !x.overflow.length));
  await p.emulateMedia({media:'screen'});
  await p.setViewportSize({width:360, height:780});
  assert.ok(await p.evaluate(() => document.body.scrollWidth<=document.body.clientWidth));
} finally {
  await b.close();
}
