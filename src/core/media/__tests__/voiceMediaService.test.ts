import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractRecognitionTranscriptParts,
  mapMicrophoneErrorAr,
  mapSpeechRecognitionErrorAr,
  mergeTranscriptIntoDraft,
  startAudioRecordingSession,
} from '../voiceMediaService.ts';

test('mapMicrophoneErrorAr distinguishes denied, dismissed prompt, iframe permissions policy, insecure context, and hardware errors', () => {
  const deniedErr = { name: 'NotAllowedError', message: 'Permission denied' };
  const deniedMsg = mapMicrophoneErrorAr(deniedErr, 'denied');
  assert.match(deniedMsg, /مرفوض مسبقاً/);
  assert.match(deniedMsg, /إعدادات إذن الموقع/);

  const promptMsg = mapMicrophoneErrorAr(
    { name: 'NotAllowedError', message: 'Permission dismissed' },
    'prompt'
  );
  assert.match(promptMsg, /اضغط على زر الميكروفون مجدداً/);
  assert.doesNotMatch(promptMsg, /إعدادات إذن الموقع/);

  const policyMsg = mapMicrophoneErrorAr(
    {
      name: 'NotAllowedError',
      message: 'Permissions policy violation: microphone is not allowed in this document.',
    },
    'prompt'
  );
  assert.match(policyMsg, /سياسة الإطار/);
  assert.doesNotMatch(policyMsg, /إعدادات إذن الموقع/);

  const secMsg = mapMicrophoneErrorAr({ name: 'SecurityError' }, 'insecure');
  assert.match(secMsg, /HTTPS/);

  const notFoundMsg = mapMicrophoneErrorAr({ name: 'NotFoundError' });
  assert.match(notFoundMsg, /لم يُعثر على ميكروفون/);
});

test('extractRecognitionTranscriptParts and mergeTranscriptIntoDraft separate final Arabic results from interim results and preserve existing text', () => {
  const parsed = extractRecognitionTranscriptParts([
    { 0: { transcript: 'أهلاً يا دروي' }, isFinal: true },
    { 0: { transcript: 'أريد مراجعة المشروع' }, isFinal: true },
    { 0: { transcript: 'كلمة مؤقتة' }, isFinal: false },
  ]);
  assert.deepEqual(parsed.finalParts, ['أهلاً يا دروي', 'أريد مراجعة المشروع']);
  assert.equal(parsed.interimText, 'كلمة مؤقتة');

  assert.equal(
    mergeTranscriptIntoDraft('', 'مرحباً يا مطور'),
    'مرحباً يا مطور'
  );
  assert.equal(
    mergeTranscriptIntoDraft('ملاحظة سابقة:', 'مرحباً يا مطور'),
    'ملاحظة سابقة: مرحباً يا مطور'
  );
  assert.equal(
    mergeTranscriptIntoDraft('نص موجود مسبقاً', ''),
    'نص موجود مسبقاً'
  );
  assert.match(mapSpeechRecognitionErrorAr('audio-capture'), /تعذر التقاط الصوت/);
  assert.match(mapSpeechRecognitionErrorAr('network'), /الشبكة/);
  assert.match(mapSpeechRecognitionErrorAr('language-not-supported'), /العربية/);
});

test('startAudioRecordingSession captures final Arabic transcript on stop/early onend, ignores interim-only text, and reports missing SpeechRecognition honestly', async () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevNavigator = (globalThis as { navigator?: unknown }).navigator;

  class FakeMediaRecorder {
    public state = 'inactive';
    public mimeType = 'audio/webm';
    public ondataavailable: ((ev: { data: Blob }) => void) | null = null;
    public onerror: (() => void) | null = null;
    static isTypeSupported() {
      return false;
    }
    start() {
      this.state = 'recording';
    }
    stop() {
      this.state = 'inactive';
    }
    addEventListener(_name: string, fn: () => void) {
      fn();
    }
  }

  const fakeStream = { getTracks: () => [{ stop() {} }] };

  // Case 1: Final Arabic transcript arrives and onend fires early before stop
  class FakeFinalRecognition {
    public lang = '';
    public continuous = false;
    public interimResults = false;
    public maxAlternatives = 1;
    public onresult: ((event: unknown) => void) | null = null;
    public onerror: ((event: unknown) => void) | null = null;
    public onend: (() => void) | null = null;
    start() {
      assert.equal(this.lang, 'ar-SA');
      this.onresult?.({
        results: [
          { 0: { transcript: 'السلام عليكم' }, isFinal: true },
          { 0: { transcript: 'نص مؤقت لا يجب تثبيته' }, isFinal: false },
        ],
      });
      this.onend?.();
    }
    stop() {
      this.onend?.();
    }
  }

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      isSecureContext: true,
      MediaRecorder: FakeMediaRecorder,
      SpeechRecognition: FakeFinalRecognition,
    },
  });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: () => Promise.resolve(fakeStream),
      },
      permissions: {
        query: () => Promise.resolve({ state: 'granted' }),
      },
    },
  });

  try {
    const started1 = await startAudioRecordingSession({ language: 'ar-SA' });
    assert.equal(started1.ok, true);
    if (started1.ok) {
      const res1 = await started1.session.stop();
      assert.ok(res1);
      assert.equal(res1.transcriptionSource, 'browser_speech_recognition');
      assert.equal(res1.transcript, 'السلام عليكم');
      assert.doesNotMatch(res1.transcript, /مؤقت/);
      assert.equal(
        mergeTranscriptIntoDraft('سؤال أول:', res1.transcript),
        'سؤال أول: السلام عليكم'
      );
    }

    // Case 2: Interim-only text must NOT be committed to transcript
    class FakeInterimOnlyRecognition extends FakeFinalRecognition {
      start() {
        this.onresult?.({
          results: [{ 0: { transcript: 'نص غير نهائي' }, isFinal: false }],
        });
      }
    }
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        isSecureContext: true,
        MediaRecorder: FakeMediaRecorder,
        SpeechRecognition: FakeInterimOnlyRecognition,
      },
    });

    const started2 = await startAudioRecordingSession({ language: 'ar-SA' });
    assert.equal(started2.ok, true);
    if (started2.ok) {
      const res2 = await started2.session.stop();
      assert.ok(res2);
      assert.equal(res2.transcript, '');
      assert.equal(res2.transcriptionSource, 'none');
      assert.equal(res2.hadInterimOnly, true);
      assert.match(res2.noteAr, /مؤقتة فقط/);
    }

    // Case 3: Unsupported browser without SpeechRecognition must stay honest
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        isSecureContext: true,
        MediaRecorder: FakeMediaRecorder,
      },
    });
    const started3 = await startAudioRecordingSession({ language: 'ar-SA' });
    assert.equal(started3.ok, true);
    if (started3.ok) {
      const res3 = await started3.session.stop();
      assert.ok(res3);
      assert.equal(res3.transcript, '');
      assert.equal(res3.recognitionSupported, false);
      assert.equal(res3.transcriptionSource, 'none');
      assert.match(res3.noteAr, /لا يدعم تحويل الصوت إلى نص/);
    }
  } finally {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: prevWindow,
    });
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: prevNavigator,
    });
  }
});

test('startAudioRecordingSession invokes getUserMedia synchronously before any await and handles dismissed prompt gracefully', async () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevNavigator = (globalThis as { navigator?: unknown }).navigator;

  let getUserMediaCalledSynchronously = false;
  let passedConstraints: unknown = null;

  class FakeMediaRecorder {
    public state = 'inactive';
    public mimeType = 'audio/webm';
    public ondataavailable: ((ev: { data: Blob }) => void) | null = null;
    public onerror: (() => void) | null = null;
    static isTypeSupported() {
      return false;
    }
    start() {
      this.state = 'recording';
    }
    stop() {
      this.state = 'inactive';
    }
    addEventListener(_name: string, fn: () => void) {
      fn();
    }
  }

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      isSecureContext: true,
      MediaRecorder: FakeMediaRecorder,
    },
  });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia(constraints: unknown) {
          getUserMediaCalledSynchronously = true;
          passedConstraints = constraints;
          return Promise.reject({
            name: 'NotAllowedError',
            message: 'Permission dismissed',
          });
        },
      },
      permissions: {
        query() {
          return Promise.resolve({ state: 'prompt' });
        },
      },
    },
  });

  try {
    const promise = startAudioRecordingSession({});
    assert.equal(getUserMediaCalledSynchronously, true);
    assert.deepEqual(passedConstraints, { audio: true });

    const res = await promise;
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.match(res.errorAr, /اضغط على زر الميكروفون مجدداً/);
      assert.doesNotMatch(res.errorAr, /إعدادات إذن الموقع/);
    }
  } finally {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: prevWindow,
    });
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: prevNavigator,
    });
  }
});
