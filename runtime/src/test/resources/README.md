`cross-language.msgpack` is the fixed TypeScript test vector produced by
`translator/scripts/cross-pack.mjs`. It checks default text, an empty ordinal
override, and explicit retention of the original text. To regenerate it, build
the translator data package, run that script, and copy the output from
`artifacts/cross-language.msgpack` into this directory.

`-PcrossLanguagePack=<path>` can test a freshly generated vector instead.
