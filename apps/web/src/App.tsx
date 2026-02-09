import { useState } from "react";
import ImageConverter from "./components/ImageConverter";
import MultiFormatConverter from "./components/MultiFormatConverter";
import { Theme, Tabs } from "@radix-ui/themes";
import { Image, Images } from "lucide-react";

function App() {
  const [activeTab, setActiveTab] = useState("single");

  return (
    <Theme>
      <div className="min-h-screen bg-gray-50">
        {/* 顶部导航 */}
        <div className="bg-white border-b border-gray-200 sticky top-0 z-10">
          <div className="max-w-[700px] mx-auto px-4">
            <Tabs.Root
              value={activeTab}
              onValueChange={setActiveTab}
              className="flex justify-center"
            >
              <Tabs.List>
                <Tabs.Trigger value="single">
                  <div className="flex items-center gap-2 py-3 px-4">
                    <Image className="size-4" />
                    <span>单格式转换</span>
                  </div>
                </Tabs.Trigger>
                <Tabs.Trigger value="multi">
                  <div className="flex items-center gap-2 py-3 px-4">
                    <Images className="size-4" />
                    <span>多格式转换</span>
                  </div>
                </Tabs.Trigger>
              </Tabs.List>
            </Tabs.Root>
          </div>
        </div>

        {/* 内容区域 */}
        {activeTab === "single" ? <ImageConverter /> : <MultiFormatConverter />}
      </div>
    </Theme>
  );
}

export default App;
