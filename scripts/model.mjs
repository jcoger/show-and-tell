// The speech model the extension bundles: Whisper base (int8, with word timestamps) as
// converted to ONNX by onnx-community, pinned to one Hugging Face revision. Each file's
// SHA-256 is checked by fetch-model.mjs, and build.mjs copies exactly these files.
export const MODEL = 'onnx-community/whisper-base_timestamped';
export const REVISION = '608c49e61301901684bc36cac8f74b95ff6b5a8e';
export const FILES = {
  'added_tokens.json': '9715fd2243b6f06a5858b5e32950d2853f73dd5bc201aafcf76f5082a2d8acd1',
  'config.json': 'f4d0608f7d918166da7edb3e188de5ef1bfe70d9802e785d271fd88111e9cf4b',
  'generation_config.json': '61070cf8de25b1e9256e8e102ded49d8d24a8369ed36ef84fdf21549e68125a0',
  'merges.txt': '2df2990a395e35e8dfbc7511e08c12d56018d8d04691e0133e5d63b21e154dc6',
  'normalizer.json': 'bf1c507dc8724ca9cf9903640dacfb69dae2f00edee4f21ceba106a7392f26dd',
  'preprocessor_config.json': 'a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d',
  'special_tokens_map.json': 'e67ae3a0aaa99abcd9f187138e12db1f65c16a14761c50ef10eef2c174a7a691',
  'tokenizer.json': '27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566',
  'tokenizer_config.json': '2e036e4dbacfdeb7242c7d4ec4149f4a16e86026048f94d1637e3a8ee9c6a573',
  'vocab.json': '50d6a919f0a0601d56a04eb583c780d18553aa388254ba3158eb6a00f13e2c1a',
  'onnx/encoder_model_quantized.onnx': '2714484ebe1bae7c1646e8eadb768bb9d415cf11763466d21f23039a29c62e6f',
  'onnx/decoder_model_merged_quantized.onnx': 'cf9a8d5bcddc0917a0078135b484cedcaf44f28909cd91910abd29dced9171db',
};
