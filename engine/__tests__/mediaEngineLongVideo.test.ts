import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import {
  assembleFinalVideo,
  extractFrameFromVideo,
  getSystemMediaRuntimeInfo,
  probeMediaFile,
  verifyFinalOutput,
} from '../media/ffmpegAssembler.ts';
import { generateMediaAsset } from '../media/mediaProviderService.ts';
import {
  createNewProductionProject,
  MediaProjectStore,
} from '../media/mediaProjectStore.ts';
import {
  compileClipPrompt,
  markDownstreamClipsStale,
  segmentLongVideoPlan,
} from '../media/storyPlanner.ts';
import {
  GenericHttpVideoProvider,
  VideoProviderRegistry,
} from '../media/videoProviderRegistry.ts';

const execFileAsync = promisify(execFile);

test('1. segmentLongVideoPlan splits 180s and 600s long videos into provider-compatible clips with no artificial limits', () => {
  const registry = new VideoProviderRegistry();
  const omniCaps = registry.listCapabilities().find((c) => c.id === 'gemini-omni-1.2-flash')!;
  const project = createNewProductionProject({
    title: 'قصة طويلة',
    storyPrompt: 'رحلة سينمائية عبر التاريخ العربي',
    targetDurationSec: 180,
  });

  const plan180 = segmentLongVideoPlan({
    storyPrompt: project.storyPrompt,
    targetDurationSec: 180,
    providerCaps: omniCaps,
    transitionDurationSec: 0.4,
    defaultTransition: 'fade',
    storyBible: project.storyBible,
  });
  assert.ok(plan180.clips.length >= 12, `Expected >= 12 clips for 180s, got ${plan180.clips.length}`);
  assert.ok(
    plan180.clips.every(
      (c) =>
        c.plannedDurationSec >= omniCaps.minClipDurationSec &&
        c.plannedDurationSec <= omniCaps.maxClipDurationSec
    )
  );
  assert.ok(
    Math.abs(plan180.estimatedAssembledSec - 180) <= omniCaps.maxClipDurationSec,
    `Estimated assembled duration ${plan180.estimatedAssembledSec}s too far from 180s`
  );

  // 10-minute video (600s) across 10s provider limit -> dozens of clips allowed!
  const tenSecCaps = { ...omniCaps, maxClipDurationSec: 10, minClipDurationSec: 2 };
  const plan600 = segmentLongVideoPlan({
    storyPrompt: 'فيلم وثائقي طويل عشر دقائق',
    targetDurationSec: 600,
    providerCaps: tenSecCaps,
    transitionDurationSec: 0.4,
    defaultTransition: 'dissolve',
    storyBible: project.storyBible,
  });
  assert.ok(plan600.clips.length >= 60, `Expected >= 60 clips for 600s, got ${plan600.clips.length}`);
});

test('2. compileClipPrompt embeds Story Bible cleanly beyond 600 chars within provider cap', () => {
  const project = createNewProductionProject({
    title: 'اختبار الاستمرارية',
    targetDurationSec: 60,
  });
  project.storyBible = {
    ...project.storyBible,
    synopsis: 'س'.repeat(180) + ' قصة ملحمية متصلة عبر فصول متعددة.',
    visualStyle: 'تصوير سينمائي واقعي 35mm مع عمق ميدان ضحل',
    colorPalette: 'أزرق ليلي، كهرماني دافئ، نحاسي خافت',
    characters: [
      {
        id: 'char_1',
        name: 'طارق',
        role: 'الراوي الرئيسي',
        appearance: 'رجل ثلاثيني بملامح شرقية وشعر داكن قصير ولحية خفيفة مرتبة',
        wardrobe: 'معطف كحلي طويل فوق قميص رمادي فاتح وحذاء جلدي بني داكن',
        colorNotes: 'أزرق كحلي ورمادي دافئ',
        referenceAssetIds: [],
      },
    ],
    locations: [
      {
        id: 'loc_1',
        name: 'المكتبة القديمة',
        description: 'مكتبة حجرية عالية السقف بأرفف خشبية مملوءة بالمخطوطات',
        lightingMood: 'ضوء دافئ من مصابيح نحاسية يتسلل عبر نوافذ مقوسة',
        props: 'طاولة خشبية عتيقة ومصباح زيت وخرائط ورقية',
        timeOfDay: 'قبيل الغروب',
        referenceAssetIds: [],
      },
    ],
  };

  const clip = {
    id: 'clip_1',
    partNumber: 1,
    sceneNumber: 1,
    clipIndex: 0,
    title: 'افتتاحية المكتبة',
    visualDescription:
      'Camera slowly glides through the arched stone corridor as Tariq opens an ancient leather-bound map under warm dusk sunlight rays illuminating floating dust particles.',
    compiledPrompt: '',
    narrationText: 'هنا بدأت الحكاية.',
    subtitleText: 'هنا بدأت الحكاية.',
    characterIds: ['char_1'],
    locationId: 'loc_1',
    continuityNote: 'Maintain exact navy coat and brass lamp placement.',
    plannedDurationSec: 8,
    continuityMode: 'ref_images' as const,
    transitionAfter: 'fade' as const,
    locked: false,
    status: 'planned' as const,
    attempts: 0,
    updatedAt: Date.now(),
  };

  const compiled = compileClipPrompt(project, clip, 4000);
  assert.ok(compiled.length > 600, `Prompt should exceed legacy 600-char limit (got ${compiled.length})`);
  assert.ok(compiled.includes('طارق'));
  assert.ok(compiled.includes('المكتبة القديمة'));
  assert.ok(compiled.includes('معطف كحلي'));

  const tight = compileClipPrompt(project, clip, 350);
  assert.ok(tight.length <= 350);
});

test('3. markDownstreamClipsStale preserves downstream clips without deleting them', () => {
  const project = createNewProductionProject({ title: 'اختبار Stale' });
  project.clips = [0, 1, 2, 3].map((idx) => ({
    id: `clip_${idx}`,
    partNumber: 1,
    sceneNumber: idx + 1,
    clipIndex: idx,
    title: `مشهد ${idx + 1}`,
    visualDescription: 'desc',
    compiledPrompt: 'desc',
    narrationText: '',
    subtitleText: '',
    characterIds: [],
    continuityNote: '',
    plannedDurationSec: 5,
    continuityMode: idx === 0 ? 'ref_images' : idx === 3 ? 'none' : 'start_frame',
    transitionAfter: 'fade',
    locked: false,
    status: 'ready',
    attempts: 1,
    updatedAt: Date.now(),
  }));

  const res = markDownstreamClipsStale(project, 'clip_0');
  assert.equal(res.clips.length, 4, 'Must NEVER delete downstream clips');
  assert.equal(res.staleCount, 2, 'Only start_frame downstream clips marked stale');
  assert.equal(res.clips[0]!.status, 'ready');
  assert.equal(res.clips[1]!.status, 'stale');
  assert.equal(res.clips[2]!.status, 'stale');
  assert.equal(res.clips[3]!.status, 'ready', 'Independent clip stays ready');
});

test('4. MediaProjectStore isolates scopes, rejects path traversal, and recovers interrupted jobs', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'droe-media-store-'));
  try {
    const store = new MediaProjectStore(tmpDir);
    const pUser = createNewProductionProject({ title: 'User Vid', userId: 'u1', mode: 'default' });
    const pDev = createNewProductionProject({ title: 'Dev Vid', userId: 'u1', mode: 'developer' });
    pUser.status = 'generating';
    pUser.job.active = true;
    pUser.clips = [
      {
        id: 'clip_int',
        partNumber: 1,
        sceneNumber: 1,
        clipIndex: 0,
        title: 'معلق',
        visualDescription: 'd',
        compiledPrompt: 'd',
        narrationText: '',
        subtitleText: '',
        characterIds: [],
        continuityNote: '',
        plannedDurationSec: 5,
        continuityMode: 'ref_images',
        transitionAfter: 'cut',
        locked: false,
        status: 'generating',
        attempts: 1,
        updatedAt: Date.now(),
      },
    ];

    store.saveProject(pUser);
    store.saveProject(pDev);

    assert.equal(store.listProjects({ userId: 'u1', mode: 'default' }).length, 1);
    assert.equal(store.listProjects({ userId: 'u1', mode: 'developer' }).length, 1);
    assert.equal(store.getProject(pDev.id, { userId: 'u1', mode: 'default' }), null);

    // Path traversal rejection
    assert.throws(() => store.resolveProjectFilePath(pUser.id, '../../etc/passwd'));
    assert.throws(() => store.getProjectDir('../escape'));

    // Restart recovery converts generating -> interrupted
    const restartedStore = new MediaProjectStore(tmpDir);
    const recovered = restartedStore.getProject(pUser.id, { userId: 'u1', mode: 'default' });
    assert.ok(recovered);
    assert.equal(recovered.status, 'interrupted');
    assert.equal(recovered.job.active, false);
    assert.equal(recovered.clips[0]!.status, 'interrupted');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('5. GenericHttpVideoProvider supports async polling & mediaProviderService fixes b64_json video mime', async () => {
  const prevEnv = {
    endpoint: process.env.DROE_MEDIA_VIDEO_ENDPOINT,
    model: process.env.DROE_MEDIA_VIDEO_MODEL,
    allowPriv: process.env.DROE_ALLOW_PRIVATE_ENDPOINTS,
    pollMs: process.env.DROE_MEDIA_VIDEO_POLL_INTERVAL_MS,
  };

  let polls = 0;
  const fakeMp4 = Buffer.from('00000018667479706d703432', 'hex');
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/generate') {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          id: 'job_1',
          status: 'processing',
          poll_url: `http://127.0.0.1:${(server.address() as { port: number }).port}/status/job_1`,
        })
      );
      return;
    }
    if (req.method === 'POST' && req.url === '/sync-b64') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: [{ b64_json: fakeMp4.toString('base64') }] }));
      return;
    }
    if (req.method === 'GET' && req.url === '/status/job_1') {
      polls += 1;
      res.setHeader('Content-Type', 'application/json');
      if (polls < 2) {
        res.end(JSON.stringify({ id: 'job_1', status: 'processing' }));
      } else {
        res.end(
          JSON.stringify({
            id: 'job_1',
            status: 'completed',
            data: [{ b64_json: fakeMp4.toString('base64') }],
          })
        );
      }
      return;
    }
    res.statusCode = 404;
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  try {
    // Honest unconfigured error when unset
    delete process.env.DROE_MEDIA_VIDEO_ENDPOINT;
    delete process.env.DROE_MEDIA_VIDEO_MODEL;
    const uncfg = new GenericHttpVideoProvider();
    assert.equal(uncfg.getCapabilities().configured, false);
    await assert.rejects(() =>
      uncfg.generateClip({
        prompt: 'test',
        durationSec: 5,
        aspectRatio: '9:16',
        resolution: '720p',
      })
    );

    // Async polling
    process.env.DROE_ALLOW_PRIVATE_ENDPOINTS = 'true';
    process.env.DROE_MEDIA_VIDEO_ENDPOINT = `http://127.0.0.1:${port}/generate`;
    process.env.DROE_MEDIA_VIDEO_MODEL = 'mock-video-v1';
    process.env.DROE_MEDIA_VIDEO_POLL_INTERVAL_MS = '500';

    const provider = new GenericHttpVideoProvider();
    const out = await provider.generateClip({
      prompt: 'Long continuity test prompt',
      durationSec: 6,
      aspectRatio: '9:16',
      resolution: '1080p',
      referenceImages: [{ mimeType: 'image/png', buffer: Buffer.from([1, 2, 3]), label: 'char' }],
    });
    assert.ok(polls >= 2);
    assert.equal(out.mimeType, 'video/mp4');
    assert.deepEqual(out.buffer, fakeMp4);

    // Legacy endpoint b64_json video mime fix
    process.env.DROE_MEDIA_VIDEO_ENDPOINT = `http://127.0.0.1:${port}/sync-b64`;
    const legacy = await generateMediaAsset({ kind: 'video', prompt: 'test clip' });
    assert.equal(legacy.kind, 'video');
    assert.equal(legacy.mimeType, 'video/mp4');
    assert.ok(legacy.dataUrl?.startsWith('data:video/mp4;base64,'));
  } finally {
    server.close();
    if (prevEnv.endpoint === undefined) delete process.env.DROE_MEDIA_VIDEO_ENDPOINT;
    else process.env.DROE_MEDIA_VIDEO_ENDPOINT = prevEnv.endpoint;
    if (prevEnv.model === undefined) delete process.env.DROE_MEDIA_VIDEO_MODEL;
    else process.env.DROE_MEDIA_VIDEO_MODEL = prevEnv.model;
    if (prevEnv.allowPriv === undefined) delete process.env.DROE_ALLOW_PRIVATE_ENDPOINTS;
    else process.env.DROE_ALLOW_PRIVATE_ENDPOINTS = prevEnv.allowPriv;
    if (prevEnv.pollMs === undefined) delete process.env.DROE_MEDIA_VIDEO_POLL_INTERVAL_MS;
    else process.env.DROE_MEDIA_VIDEO_POLL_INTERVAL_MS = prevEnv.pollMs;
  }
});

test('6. REAL FFmpeg + ffprobe assembly (9:16, mixed inputs, silent clip, xfade/acrossfade, ducking, loudnorm, Arabic ASS subtitles) & strict failure gate', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'droe-ffmpeg-e2e-'));
  try {
    const runtime = await getSystemMediaRuntimeInfo(tmpDir);
    assert.equal(runtime.ffmpegAvailable, true, 'FFmpeg must be installed');
    assert.equal(runtime.ffprobeAvailable, true, 'ffprobe must be installed');
    assert.equal(runtime.arabicFontsAvailable, true, 'Arabic font must be installed');

    const clip1 = path.join(tmpDir, 'c1.mp4');
    const clip2 = path.join(tmpDir, 'c2.mp4');
    const clip3 = path.join(tmpDir, 'c3.mp4');
    const narrWav = path.join(tmpDir, 'narr1.wav');
    const musicWav = path.join(tmpDir, 'music.wav');
    const lastFramePng = path.join(tmpDir, 'c1_last.png');
    const outMp4 = path.join(tmpDir, 'final.mp4');
    const outSrt = path.join(tmpDir, 'final.srt');
    const outAss = path.join(tmpDir, 'final.ass');

    // Clip 1: 720x1280 (9:16) with tone audio (2.0s)
    await execFileAsync('ffmpeg', [
      '-y',
      '-f', 'lavfi', '-i', 'color=c=#1e293b:s=720x1280:d=2.0:r=24',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2.0',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-shortest', clip1,
    ]);

    // Clip 2: 1280x720 (16:9 mixed!) SILENT (NO audio stream!) (2.0s)
    await execFileAsync('ffmpeg', [
      '-y',
      '-f', 'lavfi', '-i', 'color=c=#312e81:s=1280x720:d=2.0:r=30',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      clip2,
    ]);

    // Clip 3: 720x1280 with tone audio (2.0s)
    await execFileAsync('ffmpeg', [
      '-y',
      '-f', 'lavfi', '-i', 'color=c=#064e3b:s=720x1280:d=2.0:r=30',
      '-f', 'lavfi', '-i', 'sine=frequency=330:duration=2.0',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-shortest', clip3,
    ]);

    // Narration & background music WAV tones
    await execFileAsync('ffmpeg', [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=1.5',
      '-ar', '24000', '-ac', '1', narrWav,
    ]);
    await execFileAsync('ffmpeg', [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=4.0',
      '-ar', '44100', '-ac', '2', musicWav,
    ]);

    // Extract last frame for continuity chaining
    const extracted = await extractFrameFromVideo(clip1, lastFramePng, 'last');
    assert.equal(extracted, true);
    assert.ok(fs.statSync(lastFramePng).size > 0);

    // Run REAL full assembly pipeline
    const result = await assembleFinalVideo({
      clips: [
        {
          id: 'c1',
          title: 'المشهد الأول',
          videoAbsPath: clip1,
          narrationAbsPath: narrWav,
          subtitleText: 'مرحباً بكم في اختبار الفيديو الطويل',
          transitionAfter: 'fade',
        },
        {
          id: 'c2',
          title: 'المشهد الثاني',
          videoAbsPath: clip2,
          subtitleText: 'دمج مقاطع متعددة الأبعاد بدون صوت',
          transitionAfter: 'dissolve',
        },
        {
          id: 'c3',
          title: 'المشهد الثالث',
          videoAbsPath: clip3,
          subtitleText: 'تم التحقق النهائي عبر ffprobe',
          transitionAfter: 'cut',
        },
      ],
      settings: {
        aspectRatio: '9:16',
        resolutionTier: '720p',
        fitMode: 'cover',
        fps: 30,
        defaultTransition: 'fade',
        transitionDurationSec: 0.3,
        includeClipAudio: true,
        clipAudioVolume: 0.3,
        narrationVolume: 1.0,
        musicVolume: 0.25,
        enableDucking: true,
        normalizeLoudness: true,
        burnSubtitles: true,
        subtitleFontSize: 42,
        subtitleMarginBottomPct: 16,
      },
      workDir: path.join(tmpDir, 'work'),
      outputMp4Path: outMp4,
      outputSrtPath: outSrt,
      outputAssPath: outAss,
      musicAbsPath: musicWav,
    });

    assert.equal(result.verified, true, `Verification checks failed: ${JSON.stringify(result.checks)}`);
    assert.ok(result.sizeBytes > 1000);
    assert.equal(result.probe.width, 720);
    assert.equal(result.probe.height, 1280);
    assert.equal(result.probe.hasVideo, true);
    assert.equal(result.probe.hasAudio, true);
    assert.ok(fs.readFileSync(outSrt, 'utf8').includes('مرحباً بكم'));
    assert.ok(fs.readFileSync(outAss, 'utf8').includes('Noto Sans Arabic'));

    // Verify wrong-dimension failure gate catches mismatch honestly
    const badCheck = await verifyFinalOutput({
      outputPath: outMp4,
      expectedDurationSec: 5.4,
      expectedWidth: 1080,
      expectedHeight: 1920,
      expectAudio: true,
    });
    assert.equal(badCheck.verified, false);
    assert.equal(
      badCheck.checks.find((c) => c.name === 'expected_dimensions')?.ok,
      false
    );

    // Verify missing clip fails assembly honestly
    await assert.rejects(() =>
      assembleFinalVideo({
        clips: [
          {
            id: 'missing',
            title: 'مقطع مفقود',
            videoAbsPath: path.join(tmpDir, 'does_not_exist.mp4'),
            transitionAfter: 'cut',
          },
        ],
        settings: {
          aspectRatio: '9:16',
          resolutionTier: '720p',
          fitMode: 'cover',
          fps: 30,
          defaultTransition: 'cut',
          transitionDurationSec: 0,
          includeClipAudio: true,
          clipAudioVolume: 0.3,
          narrationVolume: 1,
          musicVolume: 0.2,
          enableDucking: false,
          normalizeLoudness: false,
          burnSubtitles: false,
          subtitleFontSize: 40,
          subtitleMarginBottomPct: 15,
        },
        workDir: path.join(tmpDir, 'work2'),
        outputMp4Path: path.join(tmpDir, 'bad.mp4'),
        outputSrtPath: path.join(tmpDir, 'bad.srt'),
        outputAssPath: path.join(tmpDir, 'bad.ass'),
      })
    );

    // Quick probe check on invalid file
    const badFile = path.join(tmpDir, 'corrupt.mp4');
    fs.writeFileSync(badFile, 'not a real mp4');
    const badProbe = await probeMediaFile(badFile);
    assert.equal(badProbe.ok, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
