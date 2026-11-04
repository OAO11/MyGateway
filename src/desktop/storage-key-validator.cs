// Startup validation only: stdin is an encrypted Chromium Local State key; stdout is never secret data.
using System;
using System.Security.Cryptography;
using System.Text;
internal static class StorageKeyValidator
{
    private static int Main()
    {
        byte[] encoded = null, blob = null, key = null;
        try
        {
            var input = new StringBuilder();
            int character;
            while ((character = Console.In.Read()) != -1)
            {
                if (input.Length >= 16384) return 1;
                input.Append((char)character);
            }
            encoded = Convert.FromBase64String(input.ToString());
            if (encoded.Length <= 5 || encoded[0] != 'D' || encoded[1] != 'P' || encoded[2] != 'A' || encoded[3] != 'P' || encoded[4] != 'I') return 1;
            blob = new byte[encoded.Length - 5];
            Array.Copy(encoded, 5, blob, 0, blob.Length);
            key = ProtectedData.Unprotect(blob, null, DataProtectionScope.CurrentUser);
            if (key.Length != 32) return 1;
            Console.Out.Write("OK");
            return 0;
        }
        catch { return 1; }
        finally
        {
            if (key != null) Array.Clear(key, 0, key.Length);
            if (blob != null) Array.Clear(blob, 0, blob.Length);
            if (encoded != null) Array.Clear(encoded, 0, encoded.Length);
        }
    }
}
