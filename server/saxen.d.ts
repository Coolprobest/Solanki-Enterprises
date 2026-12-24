declare module 'saxen' {
  export class Parser {
    on(event: 'openTag', handler: (name: string, attrs: () => Record<string,string>) => void): void;
    on(event: 'closeTag', handler: (name: string) => void): void;
    on(event: 'error', handler: (error: Error) => void): void;
    parse(xml: string): void;
  }
}
