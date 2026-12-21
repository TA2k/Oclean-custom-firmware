idf_component_register(
    SRC_DIRS "."
    INCLUDE_DIRS "."
    REQUIRES
        nvs_flash esp_wifi esp_netif esp_event esp_http_server mqtt
        json esp_timer esp_app_format app_update
        esp_adc driver spi_flash esp_hw_support esp_pm bt lwip mbedtls
)

foreach(asset index.html brush.js settings.js tools.js logs.js)
    set(output "${CMAKE_CURRENT_BINARY_DIR}/${asset}.gz")
    set(inputs "www/${asset}" "www/pack.cmake")
    if(asset STREQUAL "index.html")
        list(APPEND inputs "www/style.css" "www/app.js")
    endif()
    add_custom_command(OUTPUT "${output}"
        COMMAND "${CMAKE_COMMAND}" "-DASSET=${asset}" "-DOUTPUT=${output}" -P pack.cmake
        WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/www"
        DEPENDS ${inputs}
        VERBATIM)
    target_add_binary_data(${COMPONENT_LIB} "${output}" BINARY)
endforeach()
