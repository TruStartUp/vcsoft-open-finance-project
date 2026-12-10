# Scalar API Reference (vendored)

`standalone.js` is `dist/browser/standalone.js` from the npm package `@scalar/api-reference`
version `1.76.0` (MIT license, https://github.com/scalar/scalar), served by `/api/docs/scalar.js` so
the API reference loads without a third-party CDN.

SHA-256: `dcb027152bf20bf2f6dcd66e8f9fb073c1a9e274cf0b94b939a7d99ab8947060`

To update it:

```bash
npm pack @scalar/api-reference@<version>
tar -xzf scalar-api-reference-<version>.tgz package/dist/browser/standalone.js
mv package/dist/browser/standalone.js vendor/scalar/standalone.js
shasum -a 256 vendor/scalar/standalone.js   # record it here and in test/openapi.test.ts
```
