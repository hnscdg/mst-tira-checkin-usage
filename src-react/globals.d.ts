declare module '*.ts';
declare module '*.tsx';

declare global {
  interface Window {
    __ModuleLoader__: {
      load(entry: { id: string; factory: (require: (name: string) => unknown) => unknown }): void;
    };
  }
}

export {};
