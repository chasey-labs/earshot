// Standalone Electron acceptance. Uses generated tones, a temporary profile, no keys or app installation.
// ffmpeg is used only to generate MP3/M4A QA fixtures; it is not an Earshot runtime dependency.
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';
import electron from 'electron';

const root = mkdtempSync(join(tmpdir(), 'earshot-import-playback-qa-'));
function writeToneWav(name, sampleRate, channels, frames, sample) {
  const pcmBytes = frames * channels * 2;
  const wav = Buffer.alloc(44 + pcmBytes);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(channels, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * channels * 2, 28);
  wav.writeUInt16LE(channels * 2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(pcmBytes, 40);
  for (let frame = 0; frame < frames; frame++) {
    for (let channel = 0; channel < channels; channel++) {
      wav.writeInt16LE(Math.round(sample(frame / sampleRate, channel)), 44 + (frame * channels + channel) * 2);
    }
  }
  writeFileSync(join(root, name), wav);
}

const tone = (hz, time) => Math.sin(time * Math.PI * 2 * hz);
writeToneWav('tone.wav', 48000, 2, 96000, (time, channel) => tone(440, time) * (channel ? 8000 : 16000));
writeToneWav('stereo-44100.wav', 44100, 2, 44100 * 6, (time, channel) =>
  tone(440, time) * (channel ? 4000 : 12000) + tone(12000, time) * (channel ? 8000 : 12000));
writeToneWav('mono-48000.wav', 48000, 1, 393216, time => tone(440, time) * 8000 + tone(12000, time) * 10000);
writeToneWav('mono-16000.wav', 16000, 1, 16000 * 12, time => tone(440, time) * 14000);
for (const format of ['mp3', 'm4a']) {
  const run = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', join(root, 'tone.wav'), join(root, `tone.${format}`)], { encoding: 'utf8' });
  if (run.status !== 0) throw Error(`QA fixture encoder unavailable: ${run.stderr || run.error}`);
}
writeFileSync(join(root, 'broken.mp3'), 'not audio');
const longTone = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-t', '1801', '-c:a', 'libmp3lame', '-b:a', '8k', join(root, 'too-long.mp3')], { encoding: 'utf8' });
if (longTone.status !== 0) throw Error('Could not generate duration-boundary QA fixture: ' + longTone.stderr);
await build({ entryPoints: [resolve('src/renderer/media-playback.ts')], outfile: join(root, 'media.js'), bundle: true, platform: 'browser', format: 'iife', globalName: 'EarshotMedia' });
const entry = `
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { app, BrowserWindow } from 'electron';
import { decodeWithChromium } from ${JSON.stringify(resolve('src/main/import-audio-electron.ts'))};
import { importAudio } from ${JSON.stringify(resolve('src/main/import-audio.ts'))};
const root = ${JSON.stringify(root)}, results=[];
app.on('window-all-closed',()=>{});
app.setPath('userData', join(root,'profile')); app.commandLine.appendSwitch('disable-crash-reporter');
app.whenReady().then(async()=>{
try {
  let requests = 0;
  const http = createServer((_request, response) => { requests++; response.end('unexpected'); });
  await new Promise((resolve, reject) => http.once('error', reject).listen(0, '127.0.0.1', resolve));
  const probeUrl = 'http://127.0.0.1:' + http.address().port + '/decoder-probe';
  for (const ext of ['mp3','m4a']) {
    const chunks=[]; let networkProbe;
    const decoded=await decodeWithChromium(join(root,'tone.'+ext),{
      signal:new AbortController().signal, onPCM:chunk=>chunks.push(Buffer.from(chunk)),
      onProgress: () => {
        if (!networkProbe) {
          networkProbe = BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(
            'fetch(' + JSON.stringify(probeUrl) + ').then(() => false, () => true)');
        }
      }
    });
    const pcm=Buffer.concat(chunks);
    assert.ok(decoded.durationSec>=1.95&&decoded.durationSec<=2.1,ext+' duration');
    assert.equal(pcm.length,decoded.durationSec*32000);
    let max=0;for(let i=0;i<pcm.length;i+=2)max=Math.max(max,Math.abs(pcm.readInt16LE(i)));
    assert.ok(max>9000&&max<15000,ext+' mono mix amplitude: '+max);
    assert.equal(await networkProbe,true,'decoder network is blocked');
    assert.equal(BrowserWindow.getAllWindows().length,0,'hidden decoder released');
    results.push({test:'Chromium decode '+ext,pass:true,durationSec:decoded.durationSec,pcmBytes:pcm.length,peak:max});
  }
  assert.equal(requests, 0, 'decoder must never reach the local HTTP server');
  http.close();
  let corruptPcmBytes = 0;
  await assert.rejects(decodeWithChromium(join(root, 'broken.mp3'), {
    signal: new AbortController().signal,
    onPCM: chunk => { corruptPcmBytes += chunk.byteLength; },
  }), /该音频编码暂不支持/);
  assert.equal(corruptPcmBytes, 0, 'a corrupt file must not emit PCM before rejection');
  assert.equal(BrowserWindow.getAllWindows().length, 0, 'corrupt file releases the decoder window');
  results.push({ test: 'corrupt codec rejects without PCM and releases the decoder', pass: true });
  await assert.rejects(decodeWithChromium(join(root,'too-long.mp3'),{signal:new AbortController().signal,onPCM:()=>assert.fail('overlong audio must be rejected before PCM output')}),/30 分钟/);
  assert.equal(BrowserWindow.getAllWindows().length,0);
  results.push({test:'30 minute limit rejects actual 1801 second MP3 before decoding PCM',pass:true});
  const canceled=new AbortController();let committed=false;
  await assert.rejects(importAudio({sourcePath:join(root,'tone.m4a'),sessionsRoot:join(root,'cancel-sessions'),decode:decodeWithChromium,
    signal:canceled.signal,commit:()=>{committed=true;},onProgress:p=>{if(p.phase==='decoding'&&p.percent>0)canceled.abort();}}),/取消/);
  assert.equal(committed,false);assert.deepEqual(readdirSync(join(root,'cancel-sessions')),[]);assert.equal(BrowserWindow.getAllWindows().length,0);
  results.push({test:'cancel during Chromium transfer cleans staging and process',pass:true});
  let result;
  const imported=await importAudio({sourcePath:join(root,'tone.m4a'),sessionsRoot:join(root,'sessions'),decode:decodeWithChromium,commit:r=>{result=r;}});
  assert.equal(imported.id,result.id);assert.ok(readFileSync(join(root,'sessions',result.id,'system.wav')).length>64000);
  assert.deepEqual(readFileSync(join(root, 'sessions', result.id, 'original.m4a')), readFileSync(join(root, 'tone.m4a')));
  results.push({test:'real M4A import normalization and original preservation',pass:true});
  const host=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
  await host.loadURL('data:text/html,<title>Playback QA</title>');
  await host.webContents.executeJavaScript(readFileSync(join(root,'media.js'),'utf8'));
  const wavURL='data:audio/wav;base64,'+readFileSync(join(root,'sessions',result.id,'system.wav')).toString('base64');
  const playback=await host.webContents.executeJavaScript(\`(async()=>{
    const reports=[];let media;
    const player=EarshotMedia.createMediaPlayback({createAudio:()=>{media=new Audio();media.muted=true;return media;},report:r=>reports.push(r)});
    let id=0;
    const run=(action,extra={})=>player.command({token:'fixture',id:++id,action,...extra});
    await run('load',{url:\${JSON.stringify(wavURL)},rate:1.5,positionSec:0.3});
    const loaded=reports.at(-1);await run('pause');const position=media.currentTime;
    await run('rate',{rate:2});const changed=reports.at(-1);
    await run('seek',{positionSec:0});const sought=reports.at(-1);
    await run('stop');const stopped=reports.at(-1);
    return{loaded,changed,sought,stopped,position,preservesPitch:media.preservesPitch};
  })()\`);
  assert.equal(playback.loaded.status,'playing');assert.equal(playback.loaded.rate,1.5);
  assert.equal(playback.changed.status,'paused');assert.equal(playback.changed.rate,2);
  assert.equal(playback.changed.positionSec,playback.position);assert.equal(playback.preservesPitch,true);
  assert.equal(playback.sought.positionSec,0);assert.equal(playback.sought.status,'paused');assert.equal(playback.stopped.status,'idle');
  host.destroy();results.push({test:'real Chromium playback rate, paused seek, pitch and stop',pass:true,...playback});
  const cases = [
    { name: 'stereo-44100', inputRate: 44100, channels: 2, samples: 96000 },
    { name: 'mono-48000', inputRate: 48000, channels: 1, samples: 131072 },
  ];
  for (const { name, inputRate, channels, samples } of cases) {
    const imported = await importAudio({
      sourcePath: join(root, name + '.wav'), sessionsRoot: join(root, 'sessions'),
      decode: decodeWithChromium, commit: () => {},
    });
    const wav = readFileSync(join(root, 'sessions', imported.id, 'system.wav'));
    const sampleCount = (wav.length - 44) / 2;
    assert.equal(wav.readUInt16LE(22), 1);
    assert.equal(wav.readUInt32LE(24), 16000);
    assert.equal(wav.readUInt32LE(40), sampleCount * 2);
    // Compare sections straddling every old input chunk boundary to the analytical 440 Hz tone.
    const framesPerChunk = 256 * 1024 / (channels * 2);
    let worstRms = 0;
    for (let frame = framesPerChunk; frame * 16000 / inputRate + 256 < sampleCount; frame += framesPerChunk) {
      const boundary = Math.round(frame * 16000 / inputRate);
      let squaredError = 0;
      for (let index = boundary - 256; index < boundary + 256; index++) {
        const expected = Math.sin(index / 16000 * Math.PI * 2 * 440) * 8000;
        squaredError += (wav.readInt16LE(44 + index * 2) - expected) ** 2;
      }
      worstRms = Math.max(worstRms, Math.sqrt(squaredError / 512));
    }
    results.push({ test: name + ' PCM and anti-aliasing', sampleCount, expectedSamples: samples, worstRms });
  }
  const wavChecks = results.slice(-cases.length);
  assert.deepEqual(wavChecks.map(check => check.sampleCount), cases.map(fixture => fixture.samples), JSON.stringify(wavChecks));
  for (const check of wavChecks) assert.ok(check.worstRms < 250, JSON.stringify(check));
  let decodeWindowSeen = false;
  const native = await importAudio({
    sourcePath: join(root, 'mono-16000.wav'), sessionsRoot: join(root, 'sessions'),
    decode: decodeWithChromium, commit: () => {},
    onProgress: progress => {
      if (progress.phase === 'decoding' && BrowserWindow.getAllWindows().length) decodeWindowSeen = true;
    },
  });
  assert.equal(decodeWindowSeen, false, 'native WAV should bypass the decoder window');
  assert.equal(native.durationSec, 12);
  assert.deepEqual(readFileSync(join(root, 'sessions', native.id, 'system.wav')), readFileSync(join(root, 'mono-16000.wav')));
  results.push({ test: 'native 16 kHz mono WAV is preserved byte for byte', pass: true });
  writeFileSync(join(root,'result.json'),JSON.stringify({pass:true,electron:process.versions.electron,chrome:process.versions.chrome,results},null,2));
  console.log(JSON.stringify({pass:true,evidence:join(root,'result.json'),tests:results.length}));
  app.exit(0);
}catch(error){console.error(error);writeFileSync(join(root,'result.json'),JSON.stringify({pass:false,error:String(error),results},null,2));app.exit(1);}
});
`;
await build({ stdin: { contents: entry, resolveDir: process.cwd(), sourcefile: 'acceptance.mjs', loader: 'js' }, outfile: join(root, 'acceptance.mjs'), bundle: true, platform: 'node', format: 'esm', external: ['electron'] });
const qaEnv = { ...process.env }; delete qaEnv.ELECTRON_RUN_AS_NODE;
const run = spawnSync(electron, [join(root, 'acceptance.mjs')], { encoding: 'utf8', timeout: 180000, env: qaEnv });
process.stdout.write(run.stdout ?? '');process.stderr.write(run.stderr ?? '');
console.log(`Evidence: ${join(root,'result.json')}`);
if (run.error) console.error(run.error);
let passed = false; try { passed = JSON.parse(readFileSync(join(root,'result.json'),'utf8')).pass === true; } catch {}
process.exitCode = run.status === 0 && passed ? 0 : 1;
