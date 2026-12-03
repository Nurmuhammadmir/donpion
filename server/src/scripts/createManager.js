import dotenv from "dotenv";
import connectDB from "../config/db.js";
import Branch from "../models/Branch.js";
import Manager from "../models/Manager.js";

dotenv.config();

// CLI fallback for bootstrapping — day to day, managers are added by an
// admin on the «Менеджеры» page (admin/src/pages/Managers.tsx,
// /api/admin/managers). The "email" argument is the login and may be any
// login, e.g. "manager1".
// Usage: node src/scripts/createManager.js "Имя" login пароль branchId
async function run() {
  const [name, email, password, branchId] = process.argv.slice(2);

  if (!name || !email || !password || !branchId) {
    console.error('Usage: node src/scripts/createManager.js "<name>" <email> <password> <branchId>');
    console.error("Find a branchId via GET /api/branches.");
    process.exit(1);
  }

  await connectDB();

  const branch = await Branch.findById(branchId);
  if (!branch) {
    console.error(`Branch not found: ${branchId}`);
    process.exit(1);
  }

  const normalizedEmail = email.toLowerCase();
  const existing = await Manager.findOne({ email: normalizedEmail });
  if (existing) {
    console.error(`A manager with this email already exists: ${normalizedEmail}`);
    process.exit(1);
  }

  const passwordHash = await Manager.hashPassword(password);
  const manager = await Manager.create({ name, email: normalizedEmail, passwordHash, branch: branch._id });

  console.log(`Manager created: ${manager.email} (branch: ${branch.name}, id: ${manager._id})`);
  process.exit(0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
