# Artist head
`web/src/artistHead.glb` is a Mint-generated bust; `web/src/artist.ts::loadScannedHead()` keeps only triangles above
y=0.355 (head+neck), scales 0.95, hides the procedural head children, and falls back to the procedural head on load
failure. The body is procedural and animated (walk, reach, stilt, carry). To swap in a new GLB: replace the file,
re-tune `CUT`, `SC`, `CHIN` in `loadScannedHead()`, and check `e_face`-style screenshots.
