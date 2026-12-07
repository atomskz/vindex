using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace Vindex
{
    internal sealed class Shop
    {
        public string Id { get; set; }
        public string Name { get; set; }
        public string Status { get; set; }
        public bool Saved { get; set; }
        public bool External { get; set; }
        public bool Selected { get; set; } = true;
    }

    internal sealed class Offer
    {
        public string Shop { get; set; }
        public string Mode { get; set; }
        public decimal? Price { get; set; }
        public string Cost { get; set; }
        public string Stock { get; set; }
        public string Place { get; set; }
        public string Delivery { get; set; }
        public string Name { get; set; }
        public string Url { get; set; }
    }

    internal sealed class Item
    {
        public string Key { get; set; }
        public string PriceAction { get; set; }
        public string Title { get; set; }
        public string Article { get; set; }
        public string Detail { get; set; }
        public string Scheme { get; set; }
        public string Best { get; set; }
        public string Replies { get; set; }
        public List<Offer> Offers { get; set; }
    }

    internal sealed class Part
    {
        public string Title { get; set; }
        public string Status { get; set; }
        public string Note { get; set; }
        public List<Item> Items { get; set; }
    }

    internal sealed class ReportView
    {
        public string Title { get; set; }
        public string Summary { get; set; }
        public List<Part> Parts { get; set; }
    }

    internal sealed class Reply
    {
        public string Type { get; set; }
        public string Text { get; set; }
        public string Json { get; set; }
        public string[] Choices { get; set; }
        public List<Shop> Shops { get; set; }
        public ReportView View { get; set; }
    }

    internal sealed class UserError : Exception
    {
        internal UserError(string text) : base(text) { }
    }

    internal static class Engine
    {
        private static JavaScriptSerializer Serializer() => new JavaScriptSerializer { MaxJsonLength = int.MaxValue };

        private static string PrepareDirectory()
        {
            var assembly = Assembly.GetExecutingAssembly();
            var root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Vindex", "engine");
            Directory.CreateDirectory(root);
            var path = Path.Combine(root, assembly.ManifestModule.ModuleVersionId.ToString("N"));
            if (Directory.Exists(path)) return path;
            var stage = Path.Combine(root, Guid.NewGuid().ToString("N") + ".tmp");
            Directory.CreateDirectory(stage);
            try
            {
                using (var stream = assembly.GetManifestResourceStream("Vindex.Engine.zip"))
                using (var zip = new ZipArchive(stream, ZipArchiveMode.Read))
                    zip.ExtractToDirectory(stage);
                try { Directory.Move(stage, path); }
                catch (IOException) when (Directory.Exists(path)) { /* Другое окно закончило распаковку. */ }
                return path;
            }
            finally { if (Directory.Exists(stage)) Directory.Delete(stage, true); }
        }

        private static async Task Send(Process worker, object data)
        {
            var bytes = Encoding.UTF8.GetBytes(Serializer().Serialize(data) + "\n");
            await worker.StandardInput.BaseStream.WriteAsync(bytes, 0, bytes.Length);
            await worker.StandardInput.BaseStream.FlushAsync();
        }

        internal static async Task<Reply> Run(object request, CancellationToken token,
            Action<string> progress = null, Func<string[], int?> choose = null)
        {
            var path = await Task.Run(PrepareDirectory);
            token.ThrowIfCancellationRequested();
            var info = new ProcessStartInfo(Path.Combine(path, "node.exe"), @"src\desktop.js")
            {
                WorkingDirectory = path, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
            };
            using (var job = new WorkerJob())
            using (var worker = Process.Start(info))
            {
                job.Attach(worker);
                worker.BeginErrorReadLine();
                using (token.Register(job.Dispose))
                {
                    try
                    {
                        await Send(worker, request);
                        string line;
                        while ((line = await worker.StandardOutput.ReadLineAsync()) != null)
                        {
                            token.ThrowIfCancellationRequested();
                            var reply = await Task.Run(() => Serializer().Deserialize<Reply>(line));
                            switch (reply.Type)
                            {
                                case "progress": progress?.Invoke(reply.Text); break;
                                case "vehicles":
                                    var index = choose?.Invoke(reply.Choices);
                                    if (!index.HasValue) throw new OperationCanceledException();
                                    await Send(worker, new { selected = index.Value });
                                    break;
                                case "done": return reply;
                                case "error": throw new UserError(reply.Text);
                                default: throw new InvalidDataException();
                            }
                        }
                    }
                    finally { token.ThrowIfCancellationRequested(); }
                    throw new UserError("Модуль поиска неожиданно завершился. Повторите попытку.");
                }
            }
        }
    }
}
