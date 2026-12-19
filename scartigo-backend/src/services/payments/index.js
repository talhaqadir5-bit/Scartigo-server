import { config } from '../../config.js';
import * as sandbox from './sandbox.js';
import * as stripe from './stripe.js';

const providers = { sandbox, stripe };
export const activeProvider = () => config.paymentProvider;
export const providerFor = (name) => providers[name];
