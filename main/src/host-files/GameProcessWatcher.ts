import { execFile } from "node:child_process";
import type { Logger } from "../RemoteLogger";

const GAME_PROCESS_NAMES = new Set(["pathofexilesteam.exe", "pathofexile.exe"]);
const CHECK_INTERVAL_MS = 5_000;
const EXIT_GRACE_PERIOD_MS = 60_000;

export class GameProcessWatcher {
  private timer: NodeJS.Timeout | null = null;
  private hasDetectedGame = false;
  private missingSince: number | null = null;
  private isChecking = false;
  private isStopped = false;
  private lastErrorLoggedAt = 0;

  constructor(
    private logger: Logger,
    private onGameClosed: () => void,
  ) {}

  start() {
    if (process.platform !== "win32") {
      this.logger.write(
        "info [GameProcessWatcher] automatic exit is currently supported on Windows only",
      );
      return;
    }

    if (this.timer) return;

    this.logger.write(
      "info [GameProcessWatcher] monitoring PathOfExileSteam.exe and PathOfExile.exe",
    );
    this.check();
    this.timer = setInterval(() => {
      this.check();
    }, CHECK_INTERVAL_MS);
  }

  stop() {
    this.isStopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private check() {
    if (this.isChecking || this.isStopped) return;
    this.isChecking = true;

    execFile(
      "tasklist",
      ["/FO", "CSV", "/NH"],
      {
        windowsHide: true,
        timeout: CHECK_INTERVAL_MS,
        maxBuffer: 2 * 1024 * 1024,
      },
      (error, stdout) => {
        this.isChecking = false;
        if (this.isStopped) return;

        if (error) {
          const now = Date.now();
          if (now - this.lastErrorLoggedAt >= 30_000) {
            this.lastErrorLoggedAt = now;
            this.logger.write(
              `warn [GameProcessWatcher] unable to read the Windows process list: ${error.message}`,
            );
          }
          return;
        }

        const gameIsRunning = stdout.split(/\r?\n/).some((line) => {
          const imageName = line.match(/^"([^"]+)"/)?.[1].toLowerCase();
          return imageName != null && GAME_PROCESS_NAMES.has(imageName);
        });

        if (gameIsRunning) {
          if (!this.hasDetectedGame) {
            this.logger.write(
              "info [GameProcessWatcher] Path of Exile 2 detected",
            );
          }
          this.hasDetectedGame = true;
          this.missingSince = null;
          return;
        }

        // Do not exit if EE2 was launched before the game.
        if (!this.hasDetectedGame) return;

        if (this.missingSince === null) {
          this.missingSince = Date.now();
          this.logger.write(
            "info [GameProcessWatcher] PoE2 process closed; waiting 60 seconds before exiting",
          );
          return;
        }

        if (Date.now() - this.missingSince < EXIT_GRACE_PERIOD_MS) return;

        this.logger.write(
          "info [GameProcessWatcher] PoE2 remained closed; exiting Exiled Exchange 2",
        );
        this.stop();
        this.onGameClosed();
      },
    );
  }
}
