# mays-site

The personal site is organized around several contexts; this glossary currently records shared language for the Tools area.

## Tools

**Image conversion**:
Re-encoding a **Source image** into a **Target format**. Changing only a file extension is not image conversion.
_Avoid_: Format rename, extension swap

**Batch conversion**:
A single **Image conversion** operation containing multiple **Source images**.
_Avoid_: Multi-convert, bulk rename

**Conversion run**:
A single execution of **Batch conversion** using one **Target format** and one set of conversion settings.
_Avoid_: Job, task

**Conversion settings**:
The **Target format** and format-specific quality applied to a **Conversion run**.
_Avoid_: Options, config

**Source image**:
An image selected by the user for **Image conversion**.
_Avoid_: Input file, upload

**Output image**:
The encoded result of a **Source image** in its **Target format**.
_Avoid_: Converted file, export

**Failed source image**:
A **Source image** for which a **Conversion run** could not produce an **Output image**.
_Avoid_: Bad file, broken image

**Rejected source image**:
A file selected by the user that is excluded before a **Conversion run** because it fails entry validation.
_Avoid_: Invalid upload, unsupported file

**Target format**:
One of PNG, JPEG, or WebP. JPEG is the canonical name for files with `.jpg` or `.jpeg` extensions.
_Avoid_: JPG format
