const path = require('node:path')
const { app } = require('electron')

app.disableHardwareAcceleration()

const projectRoot = path.resolve(__dirname, '..')
const modelDir = path.join(
  projectRoot,
  'resources',
  'local-asr-model',
  'sherpa-onnx-streaming-paraformer-bilingual-zh-en',
)
const wavePath = process.argv[2]

if (!wavePath) {
  console.error('Usage: electron scripts/test-local-asr.cjs <16k-mono-wav>')
  process.exit(2)
}

app.whenReady().then(() => {
  const sherpa = require('sherpa-onnx-node')
  const recognizer = new sherpa.OnlineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      paraformer: {
        encoder: path.join(modelDir, 'encoder.int8.onnx'),
        decoder: path.join(modelDir, 'decoder.int8.onnx'),
      },
      tokens: path.join(modelDir, 'tokens.txt'),
      numThreads: 2,
      provider: 'cpu',
      debug: 0,
    },
    decodingMethod: 'greedy_search',
    enableEndpoint: true,
    rule1MinTrailingSilence: 1.2,
    rule2MinTrailingSilence: 1.2,
    rule3MinUtteranceLength: 30,
  })
  const stream = recognizer.createStream()
  const wave = sherpa.readWave(path.resolve(wavePath), false)
  stream.acceptWaveform({ sampleRate: wave.sampleRate, samples: wave.samples })
  stream.acceptWaveform({ sampleRate: wave.sampleRate, samples: new Float32Array(wave.sampleRate * 2) })
  while (recognizer.isReady(stream)) recognizer.decode(stream)
  const endpointDetected = recognizer.isEndpoint(stream)
  stream.inputFinished()
  while (recognizer.isReady(stream)) recognizer.decode(stream)
  console.log(JSON.stringify({
    runtime: 'electron',
    sherpaVersion: sherpa.version,
    endpointDetected,
    text: recognizer.getResult(stream).text,
  }, null, 2))
  app.quit()
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
