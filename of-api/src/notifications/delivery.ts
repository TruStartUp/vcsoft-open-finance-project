import type { LookupAddress } from "node:dns";
import { request as httpRequest, type RequestOptions } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { checkResolvedAddresses, checkTargetUrl, type Resolver, type TargetPolicy, type TargetRefusal } from "./target-policy.js";

export class TargetRefusedError extends Error {
  constructor(readonly refusal: TargetRefusal) {
    super(refusal);
    this.name = "TargetRefusedError";
  }
}

export class DeliveryTimeoutError extends Error {
  constructor() {
    super("notification delivery timed out");
    this.name = "DeliveryTimeoutError";
  }
}

export interface DeliveryOptions {
  policy: TargetPolicy;
  resolve: Resolver;
  timeoutMs: number;
  headers: Record<string, string>;
}

function guardedLookup(url: URL, options: DeliveryOptions): LookupFunction {
  return (hostname, lookupOptions, callback) => {
    const done = callback as (err: Error | null, address: string | LookupAddress[], family?: number) => void;
    options.resolve(hostname).then(
      (addresses) => {
        const refusal = checkResolvedAddresses(url, addresses, options.policy);
        if (refusal) {
          done(new TargetRefusedError(refusal), "");
          return;
        }
        const wanted = lookupOptions.family === 4 || lookupOptions.family === 6 ? addresses.filter((entry) => entry.family === lookupOptions.family) : addresses;
        if (lookupOptions.all) done(null, wanted);
        else if (wanted[0]) done(null, wanted[0].address, wanted[0].family);
        else done(new TargetRefusedError("notification_address_not_allowed"), "");
      },
      (err: Error) => done(err, ""),
    );
  };
}

/**
 * POSTs a body to a third-party URL. The target is checked before connecting and the socket only
 * opens to addresses that passed the check, so a name that later resolves elsewhere cannot reach
 * a private network. Redirects are not followed and the response body is discarded.
 */
export function deliver(target: string, body: string, options: DeliveryOptions): Promise<number> {
  const refusal = checkTargetUrl(target, options.policy);
  if (refusal) return Promise.reject(new TargetRefusedError(refusal));
  const url = new URL(target);
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  if (isIP(host) !== 0) {
    const literalRefusal = checkResolvedAddresses(url, [{ address: host, family: isIP(host) }], options.policy);
    if (literalRefusal) return Promise.reject(new TargetRefusedError(literalRefusal));
  }
  const requestOptions: RequestOptions = {
    method: "POST",
    headers: { ...options.headers, "content-length": String(Buffer.byteLength(body)) },
    agent: false,
    lookup: guardedLookup(url, options),
  };
  const send = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = send(url, requestOptions, (res) => {
      clearTimeout(timer);
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    const timer = setTimeout(() => req.destroy(new DeliveryTimeoutError()), options.timeoutMs);
    req.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    req.end(body);
  });
}
