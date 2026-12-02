try {
  importScripts("./firebase-config.js");
} catch (error) {
  self.DMDDO_CONFIG = {};
  console.info("Firebase config is missing; background push is disabled.", error);
}

const CACHE_NAME = "dmddo-shell-v22";
const APP_FILES = [
  "./dmddo.html",
  "./dmddo.css?v=19",
  "./dmddo.js",
  "./manifests/misu.webmanifest",
  "./manifests/milli.webmanifest",
  "./manifests/mates.webmanifest",
  "./assets/brand/dmddo-icon.svg",
  "./assets/brand/dmddo-icon-192.png",
  "./assets/brand/dmddo-icon-512.png",
  "./assets/brand/dmddo-icon-milli.svg",
  "./assets/brand/dmddo-icon-milli-192.png",
  "./assets/brand/dmddo-icon-milli-512.png",
  "./assets/brand/dmddo-icon-mates.svg",
  "./assets/brand/dmddo-icon-mates-192.png",
  "./assets/brand/dmddo-icon-mates-512.png"
];

const firebaseConfig = self.DMDDO_CONFIG?.firebase;
if (firebaseConfig?.apiKey && firebaseConfig?.projectId && firebaseConfig?.appId) {
  try {
    importScripts(
      "https://www.gstatic.com/firebasejs/13.0.0/firebase-app-compat.js",
      "https://www.gstatic.com/firebasejs/13.0.0/firebase-messaging-compat.js"
    );
    firebase.initializeApp(firebaseConfig);
    const messaging = firebase.messaging();
    messaging.onBackgroundMessage((payload) => {
      const appMode = payload.data?.appMode;
      const title = payload.data?.title || (appMode === "mates" ? "까먹지마라" : "보고 싶어");
      const body = payload.data?.body || (appMode === "mates"
        ? "상대가 까먹지 말라고 전했어요."
        : "상대가 당신을 생각하고 있어요 💗");
      const icon = appMode === "milli"
        ? "./assets/brand/dmddo-icon-milli-192.png"
        : appMode === "mates"
          ? "./assets/brand/dmddo-icon-mates-192.png"
          : "./assets/brand/dmddo-icon-192.png";
      return self.registration.showNotification(title, {
        body,
        icon,
        badge: icon,
        data: { url: payload.data?.url || "./dmddo.html" },
        tag: "dmddo-miss-you"
      });
    });
  } catch (error) {
    console.error("Firebase background push could not be initialized.", error);
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_FILES)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key.startsWith("dmddo-shell-") && key !== CACHE_NAME).map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || new URL(request.url).origin !== self.location.origin) return;
  if (new URL(request.url).pathname.endsWith("/firebase-config.js")) {
    event.respondWith(fetch(request, { cache: "no-store" }));
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(fetch(request).catch(() => caches.match("./dmddo.html")));
    return;
  }

  event.respondWith((async () => {
    try {
      const response = await fetch(request);
      if (response.ok) {
        const copy = response.clone();
        await caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
      }
      return response;
    } catch (error) {
      const cached = await caches.match(request);
      if (cached) return cached;
      throw error;
    }
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const path = new URL(event.notification.data?.url || "./dmddo.html", self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      const existing = clients.find((client) => "focus" in client);
      if (existing) return existing.navigate(path).then((client) => (client || existing).focus());
      return self.clients.openWindow(path);
    })
  );
});
