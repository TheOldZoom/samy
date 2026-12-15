import { ComponentType, type APIThumbnailComponent } from "discord.js";

type ThumbnailOptions = { description?: string; spoiler?: boolean };

export class ThumbnailComponent {
  constructor(
    private readonly url: string,
    private readonly options: ThumbnailOptions = {},
  ) {}

  toJSON(): APIThumbnailComponent {
    return {
      type: ComponentType.Thumbnail,
      media: {
        url: this.url,
      },
      ...this.options,
    };
  }
}

export function Thumbnail(url: string, options?: ThumbnailOptions) {
  return new ThumbnailComponent(url, options);
}
