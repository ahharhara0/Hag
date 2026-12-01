/**
 * Copyright 2018 Google Inc. All Rights Reserved.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *     http://www.apache.org/licenses/LICENSE-2.0
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// If the loader is already loaded, just stop.
if (!self.define) {
  let registry = {};

  // Used for `eval` and `importScripts` where we can't get script URL by other means.
  // In both cases, it's safe to use a global var because those functions are synchronous.
  let nextDefineUri;

  const singleRequire = (uri, parentUri) => {
    uri = new URL(uri + ".js", parentUri).href;
    return registry[uri] || (
      
        new Promise(resolve => {
          if ("document" in self) {
            const script = document.createElement("script");
            script.src = uri;
            script.onload = resolve;
            document.head.appendChild(script);
          } else {
            nextDefineUri = uri;
            importScripts(uri);
            resolve();
          }
        })
      
      .then(() => {
        let promise = registry[uri];
        if (!promise) {
          throw new Error(`Module ${uri} didn’t register its module`);
        }
        return promise;
      })
    );
  };

  self.define = (depsNames, factory) => {
    const uri = nextDefineUri || ("document" in self ? document.currentScript.src : "") || location.href;
    if (registry[uri]) {
      // Module is already loading or loaded.
      return;
    }
    let exports = {};
    const require = depUri => singleRequire(depUri, uri);
    const specialDeps = {
      module: { uri },
      exports,
      require
    };
    registry[uri] = Promise.all(depsNames.map(
      depName => specialDeps[depName] || require(depName)
    )).then(deps => {
      factory(...deps);
      return exports;
    });
  };
}
define(['./workbox-7e5eb42b'], (function (workbox) { 'use strict';

  self.skipWaiting();
  workbox.clientsClaim();
  /**
   * The precacheAndRoute() method efficiently caches and responds to
   * requests for URLs in the manifest.
   * See https://goo.gl/S9QRab
   */
  workbox.precacheAndRoute([{
    "url": "pwa-maskable-512x512.png",
    "revision": "b99a53aad53d918ddb8f3f1e1131e5e2"
  }, {
    "url": "pwa-512x512.png",
    "revision": "0b2ad0475244c4079393874d210b7758"
  }, {
    "url": "pwa-192x192.png",
    "revision": "f0ef3dabd9a8572118c2ecba4748bc9f"
  }, {
    "url": "index.html",
    "revision": "4a379f042ed32b1393219dfc3fc3bac0"
  }, {
    "url": "icon.svg",
    "revision": "da1696e10ca4ca2262b2c787880f2e1a"
  }, {
    "url": "favicon.ico",
    "revision": "ea51cbc53d708475d59e8ad5ecfc4664"
  }, {
    "url": "apple-touch-icon.png",
    "revision": "ce0698afeab8a2662d2d1de42a4827cf"
  }, {
    "url": "assets/workbox-window.prod.es5-Bd17z0YL.js",
    "revision": null
  }, {
    "url": "assets/scanWorker-Ht3ucwBf.js",
    "revision": null
  }, {
    "url": "assets/index-CiPxAs2m.js",
    "revision": null
  }, {
    "url": "assets/index-Bn089W3J.css",
    "revision": null
  }, {
    "url": "apple-touch-icon.png",
    "revision": "ce0698afeab8a2662d2d1de42a4827cf"
  }, {
    "url": "favicon.ico",
    "revision": "ea51cbc53d708475d59e8ad5ecfc4664"
  }, {
    "url": "icon.svg",
    "revision": "da1696e10ca4ca2262b2c787880f2e1a"
  }, {
    "url": "pwa-192x192.png",
    "revision": "f0ef3dabd9a8572118c2ecba4748bc9f"
  }, {
    "url": "pwa-512x512.png",
    "revision": "0b2ad0475244c4079393874d210b7758"
  }, {
    "url": "pwa-maskable-512x512.png",
    "revision": "b99a53aad53d918ddb8f3f1e1131e5e2"
  }, {
    "url": "manifest.webmanifest",
    "revision": "8f1eefe86b04d40bc20970f294f1ed85"
  }], {});
  workbox.cleanupOutdatedCaches();
  workbox.registerRoute(new workbox.NavigationRoute(workbox.createHandlerBoundToURL("index.html")));

}));
