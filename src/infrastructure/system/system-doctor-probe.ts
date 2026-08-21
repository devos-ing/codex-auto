import { stat } from "node:fs/promises";
import type { DoctorProbe } from "../../features/doctor/doctor.ts";

export const systemDoctorProbe: DoctorProbe = {
  commandExists: async (command) => {
    try {
      const process = Bun.spawn([command, "--version"], { stdout: "ignore", stderr: "ignore" });
      return (await process.exited) === 0;
    } catch {
      return false;
    }
  },
  pathExists: async (path) => {
    try {
      await stat(path);
      return true;
    } catch {
      return false;
    }
  },
};
