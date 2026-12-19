import type { ClientEvents } from "discord.js";
import type Client from "@/classes/Client";
import type Command from "@/classes/Command";
import { type default as Event, registerEvent } from "@/classes/Event";
import {
  commandCategories,
  moduleDependencies,
  modules,
  type CommandCategory,
  type ModuleId,
} from "./catalog";

export type Cleanup = () => void | Promise<void>;

type ModuleContext = {
  client: Client;
  registerCommand(command: Command): void;
  registerEvent<K extends keyof ClientEvents>(event: Event<K>): void;
  onCleanup(cleanup: Cleanup): void;
};
type ModuleInitializer = (context: ModuleContext) => void | Promise<void>;

export class ModuleRegistry {
  private readonly initialized = new Map<ModuleId, Cleanup[]>();
  private readonly initializers = new Map<ModuleId, ModuleInitializer>();

  constructor(private readonly client: Client) {}

  register(id: ModuleId, initialize: ModuleInitializer) {
    if (!Object.hasOwn(modules, id) || this.initializers.has(id)) {
      throw new Error(`Cannot register module ${id}`);
    }
    this.initializers.set(id, initialize);
  }

  async initialize() {
    try {
      for (const id of this.initializers.keys()) {
        for (const dependency of moduleDependencies(id)) {
          await this.initializeModule(dependency);
        }
        await this.initializeModule(id);
      }
    } catch (error) {
      await this.cleanup();
      throw error;
    }
  }

  private async initializeModule(id: ModuleId) {
    if (this.initialized.has(id)) return;
    const cleanup: Cleanup[] = [];
    this.initialized.set(id, cleanup);
    await this.initializers.get(id)?.({
      client: this.client,
      registerCommand: (command) => {
        if (this.client.commands.has(command.name))
          throw new Error(`Duplicate command: ${command.name}`);
        command.moduleId = id;
        this.client.commands.set(command.name, command);
        cleanup.push(() => {
          this.client.commands.delete(command.name);
        });
      },
      registerEvent: (event) => {
        cleanup.push(registerEvent(this.client, event));
      },
      onCleanup: (dispose) => {
        cleanup.push(dispose);
      },
    });
  }

  async cleanup() {
    const initialized = [...this.initialized.entries()].reverse();
    this.initialized.clear();
    for (const [id, cleanups] of initialized) {
      for (const cleanup of cleanups.reverse()) {
        try {
          await cleanup();
        } catch (error) {
          this.client.logger.error(
            { err: error, module: id },
            "Module cleanup failed",
          );
        }
      }
    }
  }
}

export function discoverCommands(client: Client, category?: CommandCategory) {
  return [...client.commands.values()].filter(
    (command) =>
      command.name !== "debug" && (!category || command.category === category),
  );
}

export function registeredCategories() {
  return Object.entries(commandCategories).map(([id, name]) => ({
    id: id as CommandCategory,
    name,
  }));
}
