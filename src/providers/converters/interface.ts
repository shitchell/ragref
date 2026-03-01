// src/providers/converters/interface.ts
export interface ExtractedLink {
  path: string;
  fragment: string | null;
  text: string;
}

export interface ConvertedDoc {
  text: string;
  title: string | null;
  links: ExtractedLink[];
  metadata: Record<string, unknown>;
}

export interface ConverterOptions {
  outputFormat?: 'plain' | 'markdown';
}

export interface Converter {
  readonly formats: string[];
  convert(filePath: string, options?: ConverterOptions): Promise<ConvertedDoc>;
}
