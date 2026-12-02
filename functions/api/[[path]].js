// Cloudflare Pages Function: minden /api/* kérést a közös kezelő kap.
import { handleApi } from '../../src/api.js';

export const onRequest = (ctx) => handleApi(ctx.request, ctx.env, ctx);
