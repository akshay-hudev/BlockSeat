// Custodial wallets. Each user gets a fresh key pair; the private key is encrypted at rest with
// AES-256-GCM (authenticated, random 96-bit IV). The key is decrypted only to sign a resale
// authorization after the owner asked for a listing through an authenticated request.
const crypto = require("crypto");
const { Wallet } = require("ethers");

const FORMAT_VERSION = "v1";

const RESALE_AUTHORIZATION_TYPES = {
  ResaleAuthorization: [
    { name: "tokenId", type: "uint256" },
    { name: "buyer", type: "address" },
    { name: "price", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
};

function createWalletService({ encryptionKey }) {
  if (!Buffer.isBuffer(encryptionKey) || encryptionKey.length !== 32) {
    throw new Error("wallet encryption key must be 32 bytes");
  }

  const encrypt = (plaintext) => {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [FORMAT_VERSION, iv.toString("base64"), tag.toString("base64"), ciphertext.toString("base64")].join(":");
  };

  const decrypt = (payload) => {
    const [version, iv, tag, ciphertext] = String(payload).split(":");
    if (version !== FORMAT_VERSION || !iv || !tag || !ciphertext) throw new Error("unsupported key format");
    const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey, Buffer.from(iv, "base64"));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64")), decipher.final()]).toString("utf8");
  };

  return {
    createWallet() {
      const wallet = Wallet.createRandom();
      return { address: wallet.address, encryptedPrivateKey: encrypt(wallet.privateKey) };
    },
    encrypt,
    decrypt,
    /** Signs an EIP-712 ResaleAuthorization with the user's custodial key. */
    async signResaleAuthorization(encryptedPrivateKey, domain, authorization) {
      const wallet = new Wallet(decrypt(encryptedPrivateKey));
      return wallet.signTypedData(domain, RESALE_AUTHORIZATION_TYPES, authorization);
    },
  };
}

module.exports = { createWalletService, RESALE_AUTHORIZATION_TYPES };
