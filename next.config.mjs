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
  // `images.unoptimized` is deliberately not set globally — Cloudinary's CDN
  // performs the f_auto/q_auto/c_fill transforms, so the components showing
  // Cloudinary images opt out per next/image call while the local seeded SVGs
  // under public/seed keep Next's optimizer.
};

export default nextConfig;
