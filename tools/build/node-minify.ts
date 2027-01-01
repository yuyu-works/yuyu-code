// The session router runs on the user's Node. Keep names in stack traces and limit the
// syntax the compressor can introduce, independently of Electron's build target.
export const nodeMinify = {
  mangle: false,
  compress: {
    target: 'es2022',
    keepNames: { function: true, class: true },
    dropDebugger: false,
  },
  codegen: { removeWhitespace: true },
}
