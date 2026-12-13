using System;
using System.IO;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;

class MakeIcon
{
    static SolidColorBrush Ink(string hex)
    {
        return new SolidColorBrush((Color)ColorConverter.ConvertFromString(hex));
    }
    [STAThread]
    static void Main(string[] args)
    {
        var visual = new DrawingVisual();
        using (var dc = visual.RenderOpen())
        {
            var bg = new LinearGradientBrush(Ink("#586FF6").Color, Ink("#2744C2").Color, 60);
            dc.DrawRoundedRectangle(bg, null, new Rect(0,0,256,256), 62,62);
            dc.DrawGeometry(Ink("#81EFE0"),null,Geometry.Parse(
                "M 100,101 H 180 Q 214,101 214,134 V 154 Q 214,174 197,183 L 199,211 Q 199,217 194,214 L 156,188 H 123 Q 100,187 100,163 Z"));
            dc.DrawGeometry(Brushes.White,new Pen(Ink("#425BDA"),8),Geometry.Parse(
                "M 75,50 H 140 Q 176,50 176,86 V 108 Q 176,145 140,145 H 102 L 62,174 Q 55,178 56,170 L 59,141 Q 37,131 37,107 V 85 Q 37,50 75,50 Z"));
            var stroke = new Pen(Ink("#3750CE"), 12) { StartLineCap=PenLineCap.Round, EndLineCap=PenLineCap.Round };
            dc.DrawLine(stroke, new Point(77,87),new Point(135,87));
            dc.DrawLine(stroke, new Point(77,110),new Point(112,110));
        }
        var bitmap = new RenderTargetBitmap(256,256,96,96,PixelFormats.Pbgra32);
        bitmap.Render(visual);
        var png = new PngBitmapEncoder();
        png.Frames.Add(BitmapFrame.Create(bitmap));
        using (var bytes=new MemoryStream())
        {
            png.Save(bytes);
            File.WriteAllBytes(args[0],bytes.ToArray());
            using (var writer=new BinaryWriter(File.Create(args[1])))
            {
                writer.Write(new byte[]{0,0,1,0,1,0,0,0,0,0,1,0,32,0});
                writer.Write((int)bytes.Length);
                writer.Write(22);
                writer.Write(bytes.ToArray());
            }
        }
    }
}
