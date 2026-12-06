






export const SECRET_SEAL_ALG = "ECDH-P256-HKDF-SHA256-AES-256-GCM";
const HKDF_INFO = "terminal-use/v1";

const IV_BYTES = 12;


export interface SealableSecretForm {
  formId: string;
  alg: string;
  publicKeySpkiB64: string;
}


export interface SealedSecret {
  ivB64: string;
  ctB64: string;
  clientPublicKeyB64: string;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function webCrypto(): SubtleCrypto {
  const api = globalThis.crypto?.subtle;
  if (!api) throw new Error("WebCrypto is unavailable, so this credential cannot be sealed.");
  return api;
}

export async function sealSecret(form: SealableSecretForm, value: string): Promise<SealedSecret> {
  if (form.alg !== SECRET_SEAL_ALG) throw new Error(`Unsupported credential form: ${form.alg}`);
  if (!value) throw new Error("The credential is empty.");
  const crypto = webCrypto();
  const hostKey = await crypto.importKey(
    "spki",
    fromBase64(form.publicKeySpkiB64),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const pair = (await crypto.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const shared = await crypto.deriveBits({ name: "ECDH", public: hostKey }, pair.privateKey, 256);
  const hkdf = await crypto.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  const aes = await crypto.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new TextEncoder().encode(form.formId),
      info: new TextEncoder().encode(HKDF_INFO),
    },
    hkdf,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"],
  );
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const sealed = await crypto.encrypt(
    { name: "AES-GCM", iv },
    aes,
    new TextEncoder().encode(JSON.stringify({ value })),
  );
  const clientPublicKeyB64 = toBase64(new Uint8Array(await crypto.exportKey("spki", pair.publicKey)));
  return { ivB64: toBase64(iv), ctB64: toBase64(new Uint8Array(sealed)), clientPublicKeyB64 };
}
