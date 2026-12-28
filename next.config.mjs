/** @type {import('next').NextConfig} */
const nextConfig = {
  // True by default on Next 14 with the App Router; stated explicitly so the
  // double-invoked effects it surfaces in development stay a visible contract.
  reactStrictMode: true,

  images: {
    // Every product photo, shop banner and shop logo is delivered from Cloudinary,
    // and next/image refuses a remote host that is not allow-listed here.
    // `remotePatterns` supersedes the deprecated `images.domains`, and
    // res.cloudinary.com is the host buildImageUrl() produces, so the two must
    // change together.
    remotePatterns: [{ protocol: 'https', hostname: 'res.cloudinary.com' }],
  },

  // Everything else stays at Next's defaults on purpose: no experimental flags,
  // no custom webpack config, no headers()/CSP block, no poweredByHeader tweak.
  // `images.unoptimized` is deliberately not set globally, and
  // `images.dangerouslyAllowSVG` stays unset: every next/image call site — the
  // Cloudinary delivery URLs and the local seeded SVGs under public/seed alike —
  // passes `unoptimized` per call, because Cloudinary's CDN performs the
  // f_auto/q_auto/c_fill transforms while Next's optimizer refuses an SVG source
  // (image/svg*) with a 400 unless `dangerouslyAllowSVG` is enabled.
};

export default nextConfig;
