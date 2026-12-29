# Who can see your data

Your RailTally password protects the app: what someone sees in a browser or in the Windows app's window. **It does not protect the files.** The database, your photos and receipts and your backups are ordinary, unencrypted files. Anyone who can open them can read your whole collection, and anyone who can change the database can get past the sign-in. So the thing to protect is who can get at the files.

## What is in the files

- Everything you entered: items, prices paid, values, locations, serial numbers, notes, orders, photos and receipts.
- Passwords are stored scrambled (hashed), so they can't be read back, but someone who can change the database can replace them. API tokens, sign-ins and invite links are stored the same way.
- Two-step sign-in keys, a single sign-on client secret and your community catalog key are stored as they are. So is the key of the Windows app's own certificate, if you use it with a phone on your network.

Changes made straight to the files don't show up in RailTally's history.

## Who can get to them

- **Anyone using your computer or server account,** and any program running as you.
- **Administrators** of the computer. With Docker, also anyone allowed to run Docker commands.
- **Anyone who gets the computer or its drive,** unless the drive is encrypted.
- **Anyone who gets a backup archive.** Each one holds the whole database and your files, with no password.

Someone who only reaches RailTally over the network, through its web page, still has to sign in (unless you turned on opening without signing in).

## Windows app

- Keep your collection's folder inside your own user folder, as suggested. RailTally asks you to confirm if you choose a folder somewhere else, because a folder such as `C:\RailTally`, or a Documents folder you moved to another drive, can usually be opened by every account on the computer. If your collection is already in a place like that, check its **Properties → Security** tab for **Users** or **Authenticated Users**.
- RailTally checks this only when you choose the folder. To see where yours is, press **Alt**, then **Help → Open the collection's folder**.
- Give other people their own Windows account, without administrator rights, and lock your screen when you walk away.

## Docker, Linux and macOS

A container keeps the program separate from the rest of the computer. It does not hide your data from that computer: the data is in a volume or folder on it.

- When it starts, RailTally closes its data folder to other accounts on the computer, so only the account it runs as (and administrators) can open it. In the Docker image that account is user ID 1000.
- It only does this to a folder of its own. If the folder is a shared one, holds anything RailTally didn't make, or belongs to another account so RailTally can't change it, it still starts, leaves the folder as it is and writes a warning to its log.
- If another account needs your backups (a script that copies them somewhere, say), point the automatic archives at a folder outside the data folder: **Settings → Admin → Backups**, under the schedule. With Docker, that folder needs its own volume or bind mount. The database copies made before an update are separate: [`RAILTALLY_BACKUP_DIR`](https://github.com/RailTally/railtally/blob/main/apps/server/README.md) moves those. RailTally doesn't close either folder, so limit who can open them yourself.

## Encrypt the drive

Drive encryption protects the files if the computer or drive is lost or stolen. On Windows, look for **Device encryption** or **BitLocker** in Settings, and save the recovery key somewhere else. Linux (LUKS) and macOS (FileVault) have their own. It does not keep out someone using the computer while it's running and signed in.

## Look after your backups

Treat a backup archive, or an [Export everything](./your-data#export-everything) zip, like the collection itself. Don't leave copies in shared folders or send them to people you wouldn't show your prices to. See [Backups](./#backups).

RailTally doesn't encrypt the database. It has to open it by itself when it starts, so the key would sit on the same computer as the data, and losing that key would lose the collection.
