// ===== Imports =====
import express from "express";
import dotenv from "dotenv";
import admin from "firebase-admin";
import { TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions/index.js";
import { NewMessage } from "telegram/events/index.js";
import input from "input";

// ===== Setup =====
dotenv.config();
const app = express();
app.use(express.json());

// ===== Helpers =====
const getReqTime = () => {
  const d = new Date();
  return (
    d.getUTCFullYear().toString() +
    String(d.getUTCMonth() + 1).padStart(2, "0") +
    String(d.getUTCDate()).padStart(2, "0") +
    String(d.getUTCHours()).padStart(2, "0") +
    String(d.getUTCMinutes()).padStart(2, "0") +
    String(d.getUTCSeconds()).padStart(2, "0")
  );
};

// Check if message time is within ±1 minute of current time
function isTimeMatch(messageTimeStr) {
  // messageTimeStr example: "09:56 AM"
  const now = new Date();

  const [timePart, period] = messageTimeStr.split(" "); // ["09:56", "AM"]
  const [hourStr, minStr] = timePart.split(":");
  let hour = parseInt(hourStr, 10);
  const min = parseInt(minStr, 10);

  if (period === "PM" && hour !== 12) hour += 12;
  if (period === "AM" && hour === 12) hour = 0;

  const messageMinutes = hour * 60 + min;
  const nowMinutes = now.getHours() * 60 + now.getMinutes();

  return Math.abs(nowMinutes - messageMinutes) <= 1;
}

// ===== Firebase Initialization =====
try {
  if (!admin.apps.length) {
    const serviceAccount = {
      type: process.env.FIREBASE_TYPE,
      project_id: process.env.FIREBASE_PROJECT_ID,
      private_key_id: process.env.FIREBASE_PRIVATE_KEY_ID,
      private_key: process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n"),
      client_email: process.env.FIREBASE_CLIENT_EMAIL,
      client_id: process.env.FIREBASE_CLIENT_ID,
      auth_uri: process.env.FIREBASE_AUTH_URI,
      token_uri: process.env.FIREBASE_TOKEN_URI,
      auth_provider_x509_cert_url:
        process.env.FIREBASE_AUTH_PROVIDER_X509_CERT_URL,
      client_x509_cert_url: process.env.FIREBASE_CLIENT_X509_CERT_URL,
      universe_domain: process.env.FIREBASE_UNIVERSE_DOMAIN,
    };

    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount),
      databaseURL: process.env.FIREBASE_DB_URL,
    });
    console.log("✅ Firebase Admin initialized");
  }
} catch (err) {
  console.error("❌ Firebase initialization failed:", err.message);
  process.exit(1);
}

const rtdb = admin.database();

// ===== Send Command to Firebase =====
async function sendToFirebase(machine, command, amount, timestamp) {
  try {
    const ref = rtdb.ref(`Washing-Machine-System/${machine}`);
    await ref.set({
      status: command, // e.g., "ON"
    });
    console.log(`✅ Firebase updated: ${machine} → ${command} (${amount})`);
  } catch (err) {
    console.error("❌ Firebase update failed:", err);
  }
}

function sanitizeKey(key) {
  // Replace invalid Firebase path characters with "_"
  return key.replace(/[.#$\[\]]/g, "_");
}

// ===== Telegram Setup =====
const apiId = parseInt(process.env.API_ID, 10);
const apiHash = process.env.API_HASH;
const stringSession = new StringSession(process.env.SESSION || "");
const washingmachineID = process.env.TARGET_Washing_Machine;
console.log("Target Washing Machine ID:", washingmachineID);

if (!apiId || !apiHash) {
  console.error("❌ Missing Telegram API_ID or API_HASH");
  process.exit(1);
}

let telegramClient;

(async () => {
  telegramClient = new TelegramClient(stringSession, apiId, apiHash, {
    connectionRetries: 5,
  });

  try {
    await telegramClient.connect();

    await telegramClient.start({
      phoneNumber: async () => await input.text("☎️ Phone number: "),
      password: async () => await input.text("🔐 Password (if 2FA): "),
      phoneCode: async () => await input.text("📲 Enter code: "),
      onError: (err) => console.error("Telegram login error:", err),
    });

    const selfUser = await telegramClient.getMe();
    console.log(`✅ Logged in as: ${selfUser.username || selfUser.id}`);
    // console.log("🔐 SESSION STRING:\n", telegramClient.session.save());

    // Load dialogs and find the target group
    const dialogs = await telegramClient.getDialogs();
    const targetGroup = dialogs.find(
      (d) => d.id.toString() === washingmachineID
    );

    if (!targetGroup) {
      console.log("[Telegram] Target group not found. Check .env");
      return;
    }

    console.log(`[Telegram] Listening to group: ${targetGroup.name}`);
    const allowedChatIds = new Set([targetGroup.id.toString()]);

    // Handle messages
    telegramClient.addEventHandler((event) => {
      const msg = event.message;
      if (!msg || !msg.message) return;

      const chatId = msg.chatId?.toString();
      if (!allowedChatIds.has(chatId)) return;

      const text = msg.message.trim();
      console.log(`📩 [Telegram] ${targetGroup.name}: ${text}`);

      const amounts = ["៛4,000", "៛2,000"];
      const machineCodes = [
        "S.T 01",
        "S.T 02",
        "S.T 03",
        "S.T 04",
        "S.T 05",
        "S.T 06",
        "S.T 07",
      ];

      const matchedAmount = amounts.find((a) => text.startsWith(a));
      const matchedMachine = machineCodes.find((code) => text.includes(code));

      const timeMatch = text.match(/(\d{1,2}:\d{2}\s[AP]M)/);
      const messageTime = timeMatch ? timeMatch[1] : null;
      console.log("Extracted time:", messageTime);
      const machineMap = {
        "S.T 01": "Washing1",
        "S.T 02": "Washing2",
        "S.T 03": "Washing3",
        "S.T 04": "Washing4",
        "S.T 05": "Washing5",
        "S.T 06": "Dryer1",
        "S.T 07": "Dryer2",
      };

      if (
        matchedAmount &&
        matchedMachine &&
        messageTime &&
        isTimeMatch(messageTime)
      ) {
        let status = "ON"; // default for washing machines

        // Handle Dryer1 & Dryer2 with amount-based durations
        if (["S.T 06", "S.T 07"].includes(matchedMachine)) {
          status = matchedAmount === "៛4,000" ? `ON\/60` : `ON\/30`;
        }

        const friendlyMachine = machineMap[matchedMachine] || matchedMachine;
        sendToFirebase(friendlyMachine, status, matchedAmount, messageTime);
        // console.log(
        //   `✅ Firebase updated: ${friendlyMachine} → ${status} (${matchedAmount})`
        // );
      } else {
        console.log(
          "⚠️ Message does not match amount, machine, or time (±1 min)"
        );
      }
    }, new NewMessage({}));
  } catch (err) {
    console.error("❌ Telegram login failed:", err);
    process.exit(1);
  }
})();

// ===== Health Check =====
app.get("/health", (req, res) => res.send("OK"));

// ===== Start Server =====
const PORT = process.env.PORT || 3000;
app.listen(PORT, () =>
  console.log(`🚀 Server running on http://localhost:${PORT}`)
);

// ===== Error Handling =====
process.on("unhandledRejection", (err) =>
  console.error("Unhandled Rejection:", err)
);
process.on("uncaughtException", (err) =>
  console.error("Uncaught Exception:", err)
);
